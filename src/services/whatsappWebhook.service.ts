// ══════════════════════════════════════════════════════════════════════
// Meta WhatsApp Business Cloud API Webhook Service
// Supports Dual-Mode Multi-Tenant Webhooks:
//   1. Platform-Level:  GET/POST /api/webhooks/whatsapp/platform/:webhookToken
//   2. Tenant-Custom:   GET/POST /api/webhooks/whatsapp/tenant/:webhookToken
//
// Security:
//   - Distinct 192-bit URL routing token & AES-256-GCM encrypted Verify Token
//   - Constant-time comparison via SHA-256 + crypto.timingSafeEqual
//   - Strict hub.challenge allow-list validation & text/plain nosniff response
//   - Optional (recommended) X-Hub-Signature-256 HMAC verification via Meta App Secret
//   - Strict per-tenant / platform isolation on delivery status updates
//   - Per-IP sliding-window rate limiting on public webhook endpoints
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { TenantModel } from '../models/tenant.model';
import {
  NotificationModel,
  WhatsAppDeliveryStatus,
} from '../models/notification.model';
import { decryptSecret, encryptSecret, generateSecureToken } from '../utils/crypto';
import logger from '../utils/logger';

const waWebhookLogger = logger.child('WhatsAppWebhookService');

const WEBHOOK_TOKEN_REGEX = /^[a-f0-9]{32,128}$/i;
const META_CHALLENGE_REGEX = /^[a-zA-Z0-9._-]{1,256}$/;
const META_SIGNATURE_REGEX = /^sha256=[a-f0-9]{64}$/i;
const MAX_ENTRIES_PER_PAYLOAD = 50;
const MAX_CHANGES_PER_ENTRY = 50;
const MAX_ITEMS_PER_CHANGE = 200;

const DELIVERY_STATUS_MAP: Record<string, WhatsAppDeliveryStatus> = {
  sent: 'SENT',
  delivered: 'DELIVERED',
  read: 'READ',
  failed: 'FAILED',
};

export interface WhatsAppWebhookCredentialsView {
  callbackUrl: string;
  verifyToken: string;
  verifiedAt: Date | null;
  lastEventAt: Date | null;
  hasAppSecret: boolean;
}

/**
 * Constant-time string comparison that does not leak input length via timing.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Validate Meta X-Hub-Signature-256 HMAC-SHA256 header against raw request body.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!rawBody || !Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    return false;
  }
  const cleanSecret = String(appSecret || '').trim();
  const cleanHeader = String(signatureHeader || '').trim();
  if (!cleanSecret || !META_SIGNATURE_REGEX.test(cleanHeader)) {
    return false;
  }

  const providedHex = cleanHeader.slice('sha256='.length).toLowerCase();
  const expectedHex = crypto
    .createHmac('sha256', cleanSecret)
    .update(rawBody)
    .digest('hex')
    .toLowerCase();

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function generateWhatsappWebhookToken(): string {
  return generateSecureToken(24); // 48 hex chars (192 bits)
}

export function generateWhatsappVerifyToken(scope: 'platform' | 'tenant'): string {
  const prefix = scope === 'platform' ? 'wa_plat_' : 'wa_tnt_';
  return `${prefix}${generateSecureToken(24)}`;
}

export function buildPlatformWhatsappWebhookUrl(webhookToken: string, baseUrl?: string): string {
  const cleanBase = String(baseUrl || appConfig.appUrl || 'http://localhost:3002').replace(/\/$/, '');
  const cleanToken = encodeURIComponent(String(webhookToken || '').trim());
  return `${cleanBase}/api/webhooks/whatsapp/platform/${cleanToken}`;
}

export function buildTenantWhatsappWebhookUrl(webhookToken: string, baseUrl?: string): string {
  const cleanBase = String(baseUrl || appConfig.appUrl || 'http://localhost:3002').replace(/\/$/, '');
  const cleanToken = encodeURIComponent(String(webhookToken || '').trim());
  return `${cleanBase}/api/webhooks/whatsapp/tenant/${cleanToken}`;
}

/**
 * Lightweight bounded in-memory sliding-window rate limiter for public webhook endpoints.
 */
export function createWebhookRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys?: number;
}) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const maxKeys = options.maxTrackedKeys || 5000;

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
    const key = `${req.method}:${ip}`;

    // Periodic bounded cleanup to prevent memory exhaustion
    if (hits.size > maxKeys) {
      for (const [k, entry] of hits.entries()) {
        if (entry.resetAt <= now) hits.delete(k);
      }
      if (hits.size > maxKeys) {
        hits.clear();
      }
    }

    const current = hits.get(key);
    if (!current || current.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    current.count += 1;
    if (current.count > options.maxRequests) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    next();
  };
}

export const whatsappWebhookVerifyRateLimiter = createWebhookRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
});

export const whatsappWebhookEventRateLimiter = createWebhookRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 300,
});

/**
 * Parse Meta WhatsApp Cloud API delivery status updates and persist them to notification_usage_logs.
 */
export async function processMetaWebhookPayload(params: {
  payload: any;
  providerMode: 'PLATFORM' | 'TENANT_CUSTOM';
  tenantId?: string;
}): Promise<{ statusesProcessed: number; statusesUpdated: number; incomingMessages: number }> {
  const payload = params.payload;
  if (!payload || typeof payload !== 'object' || payload.object !== 'whatsapp_business_account') {
    return { statusesProcessed: 0, statusesUpdated: 0, incomingMessages: 0 };
  }

  const entries = Array.isArray(payload.entry)
    ? payload.entry.slice(0, MAX_ENTRIES_PER_PAYLOAD)
    : [];

  let statusesProcessed = 0;
  let statusesUpdated = 0;
  let incomingMessages = 0;

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes)
      ? entry.changes.slice(0, MAX_CHANGES_PER_ENTRY)
      : [];

    for (const change of changes) {
      if (change?.field !== 'messages') continue;
      const value = change?.value;
      if (!value || typeof value !== 'object') continue;

      if (Array.isArray(value.messages)) {
        incomingMessages += Math.min(value.messages.length, MAX_ITEMS_PER_CHANGE);
      }

      const statuses = Array.isArray(value.statuses)
        ? value.statuses.slice(0, MAX_ITEMS_PER_CHANGE)
        : [];

      for (const st of statuses) {
        const msgId = typeof st?.id === 'string' ? st.id.trim() : '';
        const rawStatus = typeof st?.status === 'string' ? st.status.trim().toLowerCase() : '';
        const mappedStatus = DELIVERY_STATUS_MAP[rawStatus];
        if (!msgId || !mappedStatus) continue;

        statusesProcessed += 1;

        let errorMessage: string | null = null;
        if (mappedStatus === 'FAILED' && Array.isArray(st.errors) && st.errors.length > 0) {
          const firstErr = st.errors[0];
          const code = firstErr?.code ? `[${firstErr.code}] ` : '';
          const title = firstErr?.title || firstErr?.message || 'Meta delivery failed';
          const details = firstErr?.error_data?.details ? ` — ${firstErr.error_data.details}` : '';
          errorMessage = `${code}${title}${details}`.slice(0, 1000);
        }

        const affected = await NotificationModel.updateDeliveryStatusByProviderMessageId({
          providerMessageId: msgId,
          deliveryStatus: mappedStatus,
          errorMessage,
          providerMode: params.providerMode,
          tenantId: params.tenantId,
        });
        if (affected > 0) {
          statusesUpdated += affected;
        }
      }
    }
  }

  return { statusesProcessed, statusesUpdated, incomingMessages };
}

/**
 * Ensure a tenant has persisted WhatsApp webhook URL token & encrypted verify token.
 */
export async function ensureTenantWhatsappWebhookCredentials(tenant: {
  id: string;
  whatsappWebhookToken?: string | null;
  whatsappVerifyTokenEnc?: string | null;
  whatsappWebhookVerifiedAt?: Date | null;
  whatsappWebhookLastEventAt?: Date | null;
  whatsappAppSecretEnc?: string | null;
}): Promise<WhatsAppWebhookCredentialsView> {
  let webhookToken = (tenant.whatsappWebhookToken || '').trim();
  let verifyToken = decryptSecret(tenant.whatsappVerifyTokenEnc) || '';
  let needsSave = false;

  if (!webhookToken) {
    webhookToken = generateWhatsappWebhookToken();
    needsSave = true;
  }
  if (!verifyToken) {
    verifyToken = generateWhatsappVerifyToken('tenant');
    needsSave = true;
  }

  if (needsSave) {
    const verifyTokenEnc = encryptSecret(verifyToken) || '';
    await TenantModel.setWhatsappWebhookCredentials(tenant.id, webhookToken, verifyTokenEnc, false);
  }

  return {
    callbackUrl: buildTenantWhatsappWebhookUrl(webhookToken, appConfig.appUrl),
    verifyToken,
    verifiedAt: tenant.whatsappWebhookVerifiedAt || null,
    lastEventAt: tenant.whatsappWebhookLastEventAt || null,
    hasAppSecret: Boolean(tenant.whatsappAppSecretEnc),
  };
}

/**
 * Rotate a tenant's WhatsApp webhook URL token & verify token.
 */
export async function rotateTenantWhatsappWebhookCredentials(tenantId: string): Promise<{
  callbackUrl: string;
  verifyToken: string;
}> {
  const webhookToken = generateWhatsappWebhookToken();
  const verifyToken = generateWhatsappVerifyToken('tenant');
  const verifyTokenEnc = encryptSecret(verifyToken) || '';
  await TenantModel.setWhatsappWebhookCredentials(tenantId, webhookToken, verifyTokenEnc, true);
  return {
    callbackUrl: buildTenantWhatsappWebhookUrl(webhookToken, appConfig.appUrl),
    verifyToken,
  };
}

/**
 * Ensure platform-level WhatsApp webhook URL token & verify token exist.
 */
export async function ensurePlatformWhatsappWebhookCredentials(): Promise<WhatsAppWebhookCredentialsView> {
  const creds = await PlatformPaymentSettingsModel.ensurePlatformWhatsappWebhookCredentials();
  return {
    callbackUrl: buildPlatformWhatsappWebhookUrl(creds.webhookToken, appConfig.appUrl),
    verifyToken: creds.verifyToken,
    verifiedAt: creds.verifiedAt,
    lastEventAt: creds.lastEventAt,
    hasAppSecret: creds.hasAppSecret,
  };
}

/**
 * Rotate platform-level WhatsApp webhook URL token & verify token.
 */
export async function rotatePlatformWhatsappWebhookCredentials(): Promise<{
  callbackUrl: string;
  verifyToken: string;
}> {
  const creds = await PlatformPaymentSettingsModel.rotatePlatformWhatsappWebhookCredentials();
  return {
    callbackUrl: buildPlatformWhatsappWebhookUrl(creds.webhookToken, appConfig.appUrl),
    verifyToken: creds.verifyToken,
  };
}

function sendSafeChallengeResponse(res: Response, challenge: string): void {
  res
    .status(200)
    .set({
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    })
    .send(challenge);
}

/**
 * GET /api/webhooks/whatsapp/platform/:webhookToken
 * Handles Meta's webhook verification handshake for the shared Platform WhatsApp App.
 */
export async function handlePlatformWhatsappWebhookVerify(req: Request, res: Response): Promise<void> {
  try {
    const routeToken = String(req.params.webhookToken || '').trim();
    const mode = String(req.query['hub.mode'] || '').trim();
    const verifyToken = String(req.query['hub.verify_token'] || '').trim();
    const challenge = String(req.query['hub.challenge'] || '').trim();

    if (!WEBHOOK_TOKEN_REGEX.test(routeToken) || mode !== 'subscribe' || !verifyToken) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }

    if (!META_CHALLENGE_REGEX.test(challenge)) {
      res.status(400).type('text/plain').send('Invalid challenge');
      return;
    }

    const settings = await PlatformPaymentSettingsModel.getSettings();
    const expectedRouteToken = settings.platformWhatsappWebhookToken;
    const expectedVerifyToken = decryptSecret(settings.platformWhatsappVerifyTokenEnc) || '';

    if (
      !expectedRouteToken ||
      !expectedVerifyToken ||
      !timingSafeEqualStrings(routeToken, expectedRouteToken) ||
      !timingSafeEqualStrings(verifyToken, expectedVerifyToken)
    ) {
      waWebhookLogger.warn('Rejected platform WhatsApp webhook verification handshake (token mismatch)');
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }

    await PlatformPaymentSettingsModel.markPlatformWhatsappWebhookVerified();
    waWebhookLogger.info('Platform WhatsApp webhook verified successfully by Meta');
    sendSafeChallengeResponse(res, challenge);
  } catch (err: any) {
    waWebhookLogger.error('Platform WhatsApp webhook verification error', { error: err?.message });
    res.status(500).type('text/plain').send('Verification error');
  }
}

/**
 * POST /api/webhooks/whatsapp/platform/:webhookToken
 * Receives delivery status updates & inbound events for the shared Platform WhatsApp App.
 */
export async function handlePlatformWhatsappWebhookEvent(req: Request, res: Response): Promise<void> {
  try {
    const routeToken = String(req.params.webhookToken || '').trim();
    if (!WEBHOOK_TOKEN_REGEX.test(routeToken)) {
      res.status(404).json({ received: false });
      return;
    }

    const settings = await PlatformPaymentSettingsModel.getSettings();
    const expectedRouteToken = settings.platformWhatsappWebhookToken;
    if (!expectedRouteToken || !timingSafeEqualStrings(routeToken, expectedRouteToken)) {
      res.status(404).json({ received: false });
      return;
    }

    // Enforce X-Hub-Signature-256 HMAC verification whenever Meta App Secret is configured.
    // TODO(security): When App Secret is unset, POST authentication relies on the 192-bit
    // unguessable URL token; encourage admins to save their Meta App Secret for strict HMAC checks.
    const appSecret = decryptSecret(settings.platformWhatsappAppSecretEnc) || '';
    if (appSecret) {
      const signature = String(req.headers['x-hub-signature-256'] || '').trim();
      const rawBody: Buffer | undefined = (req as any).rawBody;
      if (!verifyMetaWebhookSignature(rawBody, signature, appSecret)) {
        waWebhookLogger.warn('Rejected platform WhatsApp webhook POST with invalid X-Hub-Signature-256');
        res.status(401).json({ received: false, error: 'Invalid webhook signature' });
        return;
      }
    }

    await PlatformPaymentSettingsModel.markPlatformWhatsappWebhookEventReceived();
    const summary = await processMetaWebhookPayload({
      payload: req.body,
      providerMode: 'PLATFORM',
    });

    waWebhookLogger.info('Processed platform WhatsApp webhook event', summary);
    res.status(200).json({ received: true });
  } catch (err: any) {
    waWebhookLogger.error('Platform WhatsApp webhook event handling failed', { error: err?.message });
    res.status(500).json({ received: false });
  }
}

/**
 * GET /api/webhooks/whatsapp/tenant/:webhookToken
 * Handles Meta's webhook verification handshake for a tenant's own Meta WhatsApp App.
 */
export async function handleTenantWhatsappWebhookVerify(req: Request, res: Response): Promise<void> {
  try {
    const routeToken = String(req.params.webhookToken || '').trim();
    const mode = String(req.query['hub.mode'] || '').trim();
    const verifyToken = String(req.query['hub.verify_token'] || '').trim();
    const challenge = String(req.query['hub.challenge'] || '').trim();

    if (!WEBHOOK_TOKEN_REGEX.test(routeToken) || mode !== 'subscribe' || !verifyToken) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }

    if (!META_CHALLENGE_REGEX.test(challenge)) {
      res.status(400).type('text/plain').send('Invalid challenge');
      return;
    }

    const tenant = await TenantModel.findByWhatsappWebhookToken(routeToken);
    if (!tenant || !tenant.isActive) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }

    const expectedVerifyToken = decryptSecret(tenant.whatsappVerifyTokenEnc) || '';
    if (!expectedVerifyToken || !timingSafeEqualStrings(verifyToken, expectedVerifyToken)) {
      waWebhookLogger.warn('Rejected tenant WhatsApp webhook verification handshake (token mismatch)', {
        tenantId: tenant.id,
      });
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }

    await TenantModel.markWhatsappWebhookVerified(tenant.id);
    waWebhookLogger.info('Tenant WhatsApp webhook verified successfully by Meta', {
      tenantId: tenant.id,
    });
    sendSafeChallengeResponse(res, challenge);
  } catch (err: any) {
    waWebhookLogger.error('Tenant WhatsApp webhook verification error', { error: err?.message });
    res.status(500).type('text/plain').send('Verification error');
  }
}

/**
 * POST /api/webhooks/whatsapp/tenant/:webhookToken
 * Receives delivery status updates & inbound events for a tenant's own Meta WhatsApp App.
 */
export async function handleTenantWhatsappWebhookEvent(req: Request, res: Response): Promise<void> {
  try {
    const routeToken = String(req.params.webhookToken || '').trim();
    if (!WEBHOOK_TOKEN_REGEX.test(routeToken)) {
      res.status(404).json({ received: false });
      return;
    }

    const tenant = await TenantModel.findByWhatsappWebhookToken(routeToken);
    if (!tenant || !tenant.isActive) {
      res.status(404).json({ received: false });
      return;
    }

    // Enforce X-Hub-Signature-256 HMAC verification whenever Tenant Meta App Secret is configured.
    // TODO(security): When App Secret is unset, POST authentication relies on the tenant's 192-bit
    // unguessable URL token; encourage tenants to save their Meta App Secret for strict HMAC checks.
    const appSecret = decryptSecret(tenant.whatsappAppSecretEnc) || '';
    if (appSecret) {
      const signature = String(req.headers['x-hub-signature-256'] || '').trim();
      const rawBody: Buffer | undefined = (req as any).rawBody;
      if (!verifyMetaWebhookSignature(rawBody, signature, appSecret)) {
        waWebhookLogger.warn('Rejected tenant WhatsApp webhook POST with invalid X-Hub-Signature-256', {
          tenantId: tenant.id,
        });
        res.status(401).json({ received: false, error: 'Invalid webhook signature' });
        return;
      }
    }

    await TenantModel.markWhatsappWebhookEventReceived(tenant.id);
    const summary = await processMetaWebhookPayload({
      payload: req.body,
      providerMode: 'TENANT_CUSTOM',
      tenantId: tenant.id,
    });

    waWebhookLogger.info('Processed tenant WhatsApp webhook event', {
      tenantId: tenant.id,
      ...summary,
    });
    res.status(200).json({ received: true });
  } catch (err: any) {
    waWebhookLogger.error('Tenant WhatsApp webhook event handling failed', { error: err?.message });
    res.status(500).json({ received: false });
  }
}
