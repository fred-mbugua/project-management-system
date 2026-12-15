import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import { encryptSecret } from '../src/utils/crypto';
import PlatformPaymentSettingsModel from '../src/models/platformSettings.model';
import { TenantModel } from '../src/models/tenant.model';
import { NotificationModel } from '../src/models/notification.model';
import {
  buildPlatformWhatsappWebhookUrl,
  buildTenantWhatsappWebhookUrl,
  generateWhatsappWebhookToken,
  generateWhatsappVerifyToken,
  timingSafeEqualStrings,
  verifyMetaWebhookSignature,
  createWebhookRateLimiter,
  handlePlatformWhatsappWebhookVerify,
  handlePlatformWhatsappWebhookEvent,
  handleTenantWhatsappWebhookVerify,
  handleTenantWhatsappWebhookEvent,
  rotatePlatformWhatsappWebhookCredentials,
  rotateTenantWhatsappWebhookCredentials,
} from '../src/services/whatsappWebhook.service';

function httpRequest(options: {
  port: number;
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers || {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('WhatsApp Webhook URL & Token Generation Helpers', () => {
  test('generates cryptographically strong distinct URL routing keys and prefixed verify tokens', () => {
    const platKey = generateWhatsappWebhookToken();
    const tenantKey = generateWhatsappWebhookToken();
    const platVerify = generateWhatsappVerifyToken('platform');
    const tenantVerify = generateWhatsappVerifyToken('tenant');

    expect(platKey).toMatch(/^[a-f0-9]{48}$/);
    expect(tenantKey).toMatch(/^[a-f0-9]{48}$/);
    expect(platKey).not.toEqual(tenantKey);

    expect(platVerify).toMatch(/^wa_plat_[a-f0-9]{48}$/);
    expect(tenantVerify).toMatch(/^wa_tnt_[a-f0-9]{48}$/);
    expect(platVerify).not.toEqual(tenantVerify);

    expect(buildPlatformWhatsappWebhookUrl(platKey, 'https://projects.freestylecodetechnologies.com/')).toBe(
      `https://projects.freestylecodetechnologies.com/api/webhooks/whatsapp/platform/${platKey}`
    );
    expect(buildTenantWhatsappWebhookUrl(tenantKey, 'https://projects.freestylecodetechnologies.com/')).toBe(
      `https://projects.freestylecodetechnologies.com/api/webhooks/whatsapp/tenant/${tenantKey}`
    );
  });

  test('constant-time string comparison and Meta X-Hub-Signature-256 verification fail closed', () => {
    expect(timingSafeEqualStrings('secret_abc', 'secret_abc')).toBe(true);
    expect(timingSafeEqualStrings('secret_abc', 'secret_abd')).toBe(false);
    expect(timingSafeEqualStrings('short', 'longer_value')).toBe(false);
    expect(timingSafeEqualStrings('', '')).toBe(false);

    const rawBody = Buffer.from('{"object":"whatsapp_business_account","entry":[]}', 'utf8');
    const secret = 'meta_test_app_secret_987654';
    const validSig = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    expect(verifyMetaWebhookSignature(rawBody, validSig, secret)).toBe(true);
    expect(verifyMetaWebhookSignature(rawBody, validSig, 'wrong_secret')).toBe(false);
    expect(verifyMetaWebhookSignature(Buffer.from('{"tampered":true}'), validSig, secret)).toBe(false);
    expect(verifyMetaWebhookSignature(rawBody, 'invalid-header', secret)).toBe(false);
    expect(verifyMetaWebhookSignature(undefined, validSig, secret)).toBe(false);
  });
});

describe('WhatsApp Webhook HTTP Endpoints (Platform & Tenant Custom)', () => {
  let server: http.Server;
  let port: number;

  const platformRouteToken = 'a'.repeat(48);
  const platformVerifyToken = 'wa_plat_' + 'b'.repeat(48);
  const platformAppSecret = 'plat_meta_secret_12345';

  const tenantRouteToken = 'c'.repeat(48);
  const tenantVerifyToken = 'wa_tnt_' + 'd'.repeat(48);
  const tenantAppSecret = 'tenant_meta_secret_67890';

  beforeAll(async () => {
    const app = express();
    app.use(
      express.json({
        verify: (req: any, _res, buf) => {
          if (buf && buf.length > 0) req.rawBody = buf;
        },
      })
    );
    app.get('/api/webhooks/whatsapp/platform/:webhookToken', handlePlatformWhatsappWebhookVerify);
    app.post('/api/webhooks/whatsapp/platform/:webhookToken', handlePlatformWhatsappWebhookEvent);
    app.get('/api/webhooks/whatsapp/tenant/:webhookToken', handleTenantWhatsappWebhookVerify);
    app.post('/api/webhooks/whatsapp/tenant/:webhookToken', handleTenantWhatsappWebhookEvent);

    const limitedAppLimiter = createWebhookRateLimiter({ windowMs: 60000, maxRequests: 2 });
    app.get('/api/webhooks/whatsapp/rate-test', limitedAppLimiter, (_req, res) => {
      res.status(200).send('ok');
    });

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = (server.address() as any).port as number;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('Platform GET verifies Meta handshake, echoes challenge as text/plain, and rejects invalid/XSS challenges', async () => {
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue({
      platformWhatsappWebhookToken: platformRouteToken,
      platformWhatsappVerifyTokenEnc: encryptSecret(platformVerifyToken) || '',
      platformWhatsappAppSecretEnc: encryptSecret(platformAppSecret) || '',
    } as any);
    const markVerifiedSpy = jest
      .spyOn(PlatformPaymentSettingsModel, 'markPlatformWhatsappWebhookVerified')
      .mockResolvedValue();

    // Valid Meta handshake
    const okRes = await httpRequest({
      port,
      method: 'GET',
      path: `/api/webhooks/whatsapp/platform/${platformRouteToken}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(platformVerifyToken)}&hub.challenge=1158201444`,
    });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toBe('1158201444');
    expect(okRes.headers['content-type']).toContain('text/plain');
    expect(okRes.headers['x-content-type-options']).toBe('nosniff');
    expect(okRes.headers['cache-control']).toBe('no-store');
    expect(markVerifiedSpy).toHaveBeenCalledTimes(1);

    // Wrong verify token -> 403
    const badTokRes = await httpRequest({
      port,
      method: 'GET',
      path: `/api/webhooks/whatsapp/platform/${platformRouteToken}?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=1158201444`,
    });
    expect(badTokRes.status).toBe(403);

    // XSS payload in challenge -> 400 (never reflected)
    const xssRes = await httpRequest({
      port,
      method: 'GET',
      path: `/api/webhooks/whatsapp/platform/${platformRouteToken}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(platformVerifyToken)}&hub.challenge=${encodeURIComponent('<script>alert(1)</script>')}`,
    });
    expect(xssRes.status).toBe(400);
    expect(xssRes.body).not.toContain('<script>');
  });

  test('Platform POST enforces X-Hub-Signature-256 and updates PLATFORM delivery receipts', async () => {
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue({
      platformWhatsappWebhookToken: platformRouteToken,
      platformWhatsappVerifyTokenEnc: encryptSecret(platformVerifyToken) || '',
      platformWhatsappAppSecretEnc: encryptSecret(platformAppSecret) || '',
    } as any);
    jest.spyOn(PlatformPaymentSettingsModel, 'markPlatformWhatsappWebhookEventReceived').mockResolvedValue();
    const updateStatusSpy = jest
      .spyOn(NotificationModel, 'updateDeliveryStatusByProviderMessageId')
      .mockResolvedValue(1);

    const bodyStr = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '107000111',
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: 'wamid.HBgLMjU0NzEyMzQ1Njc4', status: 'delivered', timestamp: '1797195810' },
                ],
              },
            },
          ],
        },
      ],
    });

    // Missing / bad signature must fail closed (401)
    const badSigRes = await httpRequest({
      port,
      method: 'POST',
      path: `/api/webhooks/whatsapp/platform/${platformRouteToken}`,
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
      },
      body: bodyStr,
    });
    expect(badSigRes.status).toBe(401);
    expect(updateStatusSpy).not.toHaveBeenCalled();

    // Valid HMAC-SHA256 signature succeeds and updates PLATFORM-scoped log
    const validSig = 'sha256=' + crypto.createHmac('sha256', platformAppSecret).update(bodyStr, 'utf8').digest('hex');
    const okRes = await httpRequest({
      port,
      method: 'POST',
      path: `/api/webhooks/whatsapp/platform/${platformRouteToken}`,
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': validSig,
      },
      body: bodyStr,
    });
    expect(okRes.status).toBe(200);
    expect(updateStatusSpy).toHaveBeenCalledWith({
      providerMessageId: 'wamid.HBgLMjU0NzEyMzQ1Njc4',
      deliveryStatus: 'DELIVERED',
      errorMessage: null,
      providerMode: 'PLATFORM',
      tenantId: undefined,
    });
  });

  test('Tenant GET & POST enforce tenant lookup, active status, HMAC signature, and strict tenant isolation', async () => {
    jest.spyOn(TenantModel, 'findByWhatsappWebhookToken').mockResolvedValue({
      id: 'tenant-acme-001',
      name: 'Acme Builders Ltd',
      isActive: true,
      whatsappEnabled: true,
      whatsappProviderMode: 'TENANT_CUSTOM',
      whatsappPhoneNumberId: '109283746512345',
      whatsappWebhookToken: tenantRouteToken,
      whatsappVerifyTokenEnc: encryptSecret(tenantVerifyToken) || '',
      whatsappAppSecretEnc: encryptSecret(tenantAppSecret) || '',
    });
    const markTenantVerifiedSpy = jest
      .spyOn(TenantModel, 'markWhatsappWebhookVerified')
      .mockResolvedValue();
    jest.spyOn(TenantModel, 'markWhatsappWebhookEventReceived').mockResolvedValue();
    const updateStatusSpy = jest
      .spyOn(NotificationModel, 'updateDeliveryStatusByProviderMessageId')
      .mockResolvedValue(1);

    // Tenant verification handshake
    const verifyRes = await httpRequest({
      port,
      method: 'GET',
      path: `/api/webhooks/whatsapp/tenant/${tenantRouteToken}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(tenantVerifyToken)}&hub.challenge=99887766`,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toBe('99887766');
    expect(markTenantVerifiedSpy).toHaveBeenCalledWith('tenant-acme-001');

    // Tenant POST failed delivery receipt with valid signature
    const bodyStr = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-tenant-1',
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  {
                    id: 'wamid.TENANT_MSG_1',
                    status: 'failed',
                    errors: [{ code: 131047, title: 'Re-engagement message' }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const validSig = 'sha256=' + crypto.createHmac('sha256', tenantAppSecret).update(bodyStr, 'utf8').digest('hex');

    const postRes = await httpRequest({
      port,
      method: 'POST',
      path: `/api/webhooks/whatsapp/tenant/${tenantRouteToken}`,
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': validSig,
      },
      body: bodyStr,
    });
    expect(postRes.status).toBe(200);
    expect(updateStatusSpy).toHaveBeenCalledWith({
      providerMessageId: 'wamid.TENANT_MSG_1',
      deliveryStatus: 'FAILED',
      errorMessage: '[131047] Re-engagement message',
      providerMode: 'TENANT_CUSTOM',
      tenantId: 'tenant-acme-001',
    });
  });

  test('Rate limiter blocks excessive calls with 429 Too Many Requests', async () => {
    const r1 = await httpRequest({ port, method: 'GET', path: '/api/webhooks/whatsapp/rate-test' });
    const r2 = await httpRequest({ port, method: 'GET', path: '/api/webhooks/whatsapp/rate-test' });
    const r3 = await httpRequest({ port, method: 'GET', path: '/api/webhooks/whatsapp/rate-test' });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });

  test('Rotation helpers generate fresh platform & tenant URLs and verify tokens', async () => {
    jest.spyOn(PlatformPaymentSettingsModel, 'rotatePlatformWhatsappWebhookCredentials').mockResolvedValue({
      webhookToken: 'e'.repeat(48),
      verifyToken: 'wa_plat_' + 'f'.repeat(48),
    });
    const setTenantSpy = jest.spyOn(TenantModel, 'setWhatsappWebhookCredentials').mockResolvedValue();

    const platRotated = await rotatePlatformWhatsappWebhookCredentials();
    expect(platRotated.callbackUrl).toContain(`/api/webhooks/whatsapp/platform/${'e'.repeat(48)}`);
    expect(platRotated.verifyToken).toBe('wa_plat_' + 'f'.repeat(48));

    const tenantRotated = await rotateTenantWhatsappWebhookCredentials('tenant-123');
    expect(tenantRotated.callbackUrl).toMatch(/\/api\/webhooks\/whatsapp\/tenant\/[a-f0-9]{48}$/);
    expect(tenantRotated.verifyToken).toMatch(/^wa_tnt_[a-f0-9]{48}$/);
    expect(setTenantSpy).toHaveBeenCalledWith(
      'tenant-123',
      expect.stringMatching(/^[a-f0-9]{48}$/),
      expect.stringMatching(/^enc:v1:/),
      true
    );
  });
});

describe('Role Separation & UI Hygiene for Platform vs Tenant WhatsApp Setup', () => {
  const ROOT = process.cwd();

  test('platform-messaging-settings partial has zero inline CSS/JS and contains no tenant custom mode radios', () => {
    const partial = fs.readFileSync(
      path.join(ROOT, 'src/views/partials/platform-messaging-settings.ejs'),
      'utf8'
    );
    expect(partial).not.toMatch(/<style\b/i);
    expect(partial).not.toMatch(/\bstyle\s*=/i);
    expect(partial).not.toMatch(/\bon[a-z]+\s*=/i);
    expect(partial).not.toMatch(/javascript:/i);
    expect(partial).not.toMatch(/<script\b/i);
    expect(partial).not.toContain('TENANT_CUSTOM');
    expect(partial).toContain('platformWhatsappCallbackUrl');
    expect(partial).toContain('platformWhatsappVerifyToken');
    expect(partial).toContain('platformWhatsappTemplateSample');
    expect(partial).toContain('sent on behalf of *{{1}}*');
    for (let i = 1; i <= 6; i++) {
      expect(partial).toContain(`{{${i}}}`);
    }
  });

  test('settings view hides tenant dual-mode cards for Super Admin and shows Platform-only setup & Tenant Meta template guide', () => {
    const settingsView = fs.readFileSync(
      path.join(ROOT, 'src/views/pages/settings/index.ejs'),
      'utf8'
    );
    // Tenant-only cards are wrapped in a guard that excludes the platform admin
    expect(settingsView).toMatch(/<% (?:\} else )?if \(!isPlatformAdminUser\b/);
    expect(settingsView).toContain('id="platform-admin-messaging-form"');
    expect(settingsView).toContain("include('../../partials/platform-messaging-settings'");
    expect(settingsView).toContain('id="tenantWhatsappTemplateGuide"');
    expect(settingsView).toContain('id="tenantWhatsappTemplateSample"');
    expect(settingsView).toContain('on behalf of <%= tenant.name %>');
    for (let i = 1; i <= 5; i++) {
      expect(settingsView).toContain(`{{${i}}}`);
    }
  });
});
