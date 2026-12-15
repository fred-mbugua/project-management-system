import fs from 'fs';
import path from 'path';

// Every email the platform sends must carry an unsubscribe link and must not reach
// an address that unsubscribed from that kind of email or from all email.

jest.mock('puppeteer-core', () => ({ __esModule: true, default: {} }));

const mockLogger: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), fatal: jest.fn(), child: jest.fn() };
mockLogger.child.mockReturnValue(mockLogger);
jest.mock('../src/utils/logger', () => ({ __esModule: true, logger: mockLogger, default: mockLogger }));

const mockSendMail = jest.fn();
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: jest.fn(() => ({ sendMail: mockSendMail, verify: jest.fn() })) },
}));

jest.mock('../src/config/database', () => ({ query: jest.fn(), pool: {} }));
jest.mock('../src/queue/jobQueue', () => ({ JobQueue: { dispatch: jest.fn(), enqueue: jest.fn() } }));
jest.mock('../src/utils/crypto', () => ({ decryptSecret: (v: string) => v, encryptSecret: (v: string) => v }));

const mockBlockingScope = jest.fn();
jest.mock('../src/models/emailSuppression.model', () => ({
  __esModule: true,
  default: { blockingScope: (...a: any[]) => mockBlockingScope(...a) },
  EmailSuppressionModel: { blockingScope: (...a: any[]) => mockBlockingScope(...a) },
}));

jest.mock('../src/models/platformSettings.model', () => ({
  __esModule: true,
  default: {
    getSettings: jest.fn(async () => ({
      platformSmtpHost: 'smtp.example.com',
      platformSmtpUser: 'mailer@example.com',
      platformSmtpPassEnc: 'secret',
      platformSmtpPort: 587,
      platformSmtpFromEmail: 'mailer@example.com',
      platformSmtpFromName: 'PM Platform',
      platformEmailEnabled: true,
    })),
  },
  isPlaceholderCredential: () => false,
}));

const mockRecordLog = jest.fn();
jest.mock('../src/models/notification.model', () => ({
  NotificationModel: { recordLog: (...a: any[]) => mockRecordLog(...a) },
  getCurrentUsageMonth: () => '2026-12',
}));
jest.mock('../src/models/tenant.model', () => ({
  TenantModel: {
    findById: jest.fn(async () => ({ id: 'tenant-1', name: 'Acme Builders', email: 'billing@acme.test', emailProviderMode: 'PLATFORM' })),
  },
}));
jest.mock('../src/services/notificationQuota.service', () => ({
  NotificationQuotaService: { checkPlatformQuota: jest.fn(async () => ({ allowed: true })) },
}));

import { EmailService } from '../src/services/email.service';
import {
  addUnsubscribeFooter,
  createPreferenceToken,
  preferenceUrl,
  readPreferenceToken,
} from '../src/services/emailPreferences.service';

const ROOT = path.resolve(__dirname, '..');

describe('preference tokens', () => {
  test('round-trip email, stream and organization', () => {
    const t = createPreferenceToken('Jane@Example.com', 'ORG', 'tenant-9');
    expect(readPreferenceToken(t)).toEqual({ email: 'jane@example.com', stream: 'ORG', tenantId: 'tenant-9' });
    expect(readPreferenceToken(createPreferenceToken('a@b.co', 'ACCOUNT'))).toEqual({ email: 'a@b.co', stream: 'ACCOUNT', tenantId: null });
  });

  test('reject tampered or malformed tokens', () => {
    const t = createPreferenceToken('jane@example.com', 'ACCOUNT');
    const [payload, sig] = t.split('.');
    const forged = Buffer.from('victim@example.com\nACCOUNT\n').toString('base64url');
    expect(readPreferenceToken(`${forged}.${sig}`)).toBeNull();
    expect(readPreferenceToken(`${payload}.${'0'.repeat(32)}`)).toBeNull();
    expect(readPreferenceToken(payload)).toBeNull();
    expect(readPreferenceToken('')).toBeNull();
  });

  test('footer goes before </body> and links to the preference page', () => {
    const url = preferenceUrl('jane@example.com', 'ACCOUNT');
    const html = addUnsubscribeFooter('<html><body><p>Hi</p></body></html>', url, 'ACCOUNT');
    expect(html.indexOf('data-email-unsubscribe')).toBeLessThan(html.indexOf('</body>'));
    expect(html).toContain('/e/p/');
    expect(addUnsubscribeFooter('<p>Hi</p>', url, 'ACCOUNT')).toMatch(/<p>Hi<\/p><table/);
  });
});

describe('EmailService: platform emails', () => {
  const svc = new EmailService({ maxRetries: 0, retryBaseDelayMs: 1 });

  beforeEach(() => {
    mockSendMail.mockReset().mockResolvedValue({ messageId: 'm1' });
    mockBlockingScope.mockReset().mockResolvedValue(null);
  });

  test('adds the unsubscribe footer and one-click headers', async () => {
    const res = await svc.deliverPlatformEmail({ to: 'Owner <owner@example.com>', subject: 'Renew', html: '<body>Renew soon</body>', stream: 'ACCOUNT' });
    expect(res.ok).toBe(true);
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.html).toContain('Unsubscribe or choose which emails you get');
    expect(mail.text).toContain('/e/p/');
    expect(mail.headers['List-Unsubscribe']).toMatch(/^<https?:\/\/.+\/e\/p\/.+>$/);
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const token = mail.headers['List-Unsubscribe'].split('/e/p/')[1].replace('>', '');
    expect(readPreferenceToken(token)).toEqual({ email: 'owner@example.com', stream: 'ACCOUNT', tenantId: null });
  });

  test('does not send to an address that unsubscribed', async () => {
    mockBlockingScope.mockResolvedValue('ALL');
    const res = await svc.deliverPlatformEmail({ to: 'gone@example.com', subject: 'x', html: 'x', stream: 'PROJECT_INVITES' });
    expect(res).toEqual({ ok: true, suppressed: true });
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(mockBlockingScope).toHaveBeenCalledWith('gone@example.com', 'PROJECT_INVITES', undefined);
  });

  test('essential notices only honour "all email"', async () => {
    await svc.deliverPlatformEmail({ to: 'a@example.com', subject: 'x', html: 'x', stream: 'PLATFORM_UPDATES', essential: true, headers: { 'List-Unsubscribe': '<https://x/e/u/t>' } });
    expect(mockBlockingScope).toHaveBeenCalledWith('a@example.com', 'ALL');
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  test('keeps a caller-supplied unsubscribe link (broadcasts)', async () => {
    await svc.deliverPlatformEmail({ to: 'a@example.com', subject: 'x', html: '<body>x</body>', stream: 'PLATFORM_UPDATES', headers: { 'List-Unsubscribe': '<https://x/e/u/t>' } });
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.headers['List-Unsubscribe']).toBe('<https://x/e/u/t>');
    expect(mail.html).not.toContain('data-email-unsubscribe');
  });

  test('fails closed (retryable) when the unsubscribe check errors', async () => {
    mockBlockingScope.mockRejectedValue(new Error('db down'));
    const res = await svc.deliverPlatformEmail({ to: 'a@example.com', subject: 'x', html: 'x', stream: 'ACCOUNT' });
    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  test('TEST emails skip the check and the footer', async () => {
    await svc.deliverPlatformEmail({ to: 'admin@example.com', subject: 'x', html: 'x', stream: 'TEST' });
    expect(mockBlockingScope).not.toHaveBeenCalled();
    expect(mockSendMail.mock.calls[0][0].html).toBe('x');
  });
});

describe('EmailService: organization emails', () => {
  const svc = new EmailService({ maxRetries: 0, retryBaseDelayMs: 1 });

  beforeEach(() => {
    mockSendMail.mockReset().mockResolvedValue({ messageId: 'm1' });
    mockBlockingScope.mockReset().mockResolvedValue(null);
    mockRecordLog.mockReset();
  });

  test('invoice emails carry an organization unsubscribe link', async () => {
    const res = await svc.sendTenantEmail({ tenantId: 'tenant-1', eventType: 'MANUAL_INVOICE', to: 'client@example.com', subject: 'Invoice', html: '<body>Pay</body>' });
    expect(res.sent).toBe(true);
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.html).toContain('Acme Builders sent you this email');
    const token = mail.headers['List-Unsubscribe'].split('/e/p/')[1].replace('>', '');
    expect(readPreferenceToken(token)).toEqual({ email: 'client@example.com', stream: 'ORG', tenantId: 'tenant-1' });
  });

  test('unsubscribed client: not sent, logged as SUPPRESSED, clear message', async () => {
    mockBlockingScope.mockResolvedValue('ORG');
    const res = await svc.sendTenantEmail({ tenantId: 'tenant-1', eventType: 'PAYMENT_RECEIPT', to: 'client@example.com', subject: 'Receipt', html: 'x' });
    expect(res.sent).toBe(false);
    expect(res.suppressed).toBe(true);
    expect(res.error).toContain('unsubscribed from emails from Acme Builders');
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(mockRecordLog).toHaveBeenCalledWith(expect.objectContaining({ status: 'SUPPRESSED' }));
  });
});

describe('every send path declares its stream', () => {
  test('platform email call sites pass a stream', () => {
    const files = ['subscriptionBilling', 'subscription', 'paystackBilling', 'platformMpesaC2b', 'projectCollaboration', 'broadcast'];
    for (const f of files) {
      const src = fs.readFileSync(path.join(ROOT, 'src/services', `${f}.service.ts`), 'utf8');
      const calls = src.split(/emailService\.(?:sendEmail|queueEmail|deliverPlatformEmail)\(/).slice(1);
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(c.slice(0, 900)).toMatch(/stream: '/);
    }
  });

  test('nothing else calls nodemailer sendMail directly', () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
    const offenders = walk(path.join(ROOT, 'src'))
      .filter((f) => !f.endsWith(path.join('services', 'email.service.ts')))
      .filter((f) => /\.sendMail\(/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
