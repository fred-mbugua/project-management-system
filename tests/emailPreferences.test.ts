import fs from 'fs';
import path from 'path';

// Optional emails (product updates, project invitations) carry an unsubscribe link and must not
// reach an address that unsubscribed. Billing emails and maintenance notices are always sent,
// carry no unsubscribe link, and invite users who don't get product updates to subscribe.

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
const mockUpdatesStatus = jest.fn();
const mockRecordConsent = jest.fn();
const mockAddPlatformUpdates = jest.fn();
const mockSuppressionModel = {
  blockingScope: (...a: any[]) => mockBlockingScope(...a),
  updatesStatus: (...a: any[]) => mockUpdatesStatus(...a),
  recordUpdatesConsent: (...a: any[]) => mockRecordConsent(...a),
  addPlatformUpdates: (...a: any[]) => mockAddPlatformUpdates(...a),
  add: jest.fn(),
  remove: jest.fn(),
};
jest.mock('../src/models/emailSuppression.model', () => ({
  __esModule: true,
  default: mockSuppressionModel,
  EmailSuppressionModel: mockSuppressionModel,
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
  EmailPreferencesService,
  addSubscribeFooter,
  addUnsubscribeFooter,
  createPreferenceToken,
  isMandatoryStream,
  preferenceUrl,
  readPreferenceToken,
} from '../src/services/emailPreferences.service';
import { isAlwaysSend } from '../src/models/broadcast.model';
import { renderBroadcastEmail } from '../src/services/broadcast.service';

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
    mockUpdatesStatus.mockReset().mockResolvedValue({ isUser: true, subscribed: true });
  });

  test('billing emails are always sent, with no unsubscribe link', async () => {
    mockBlockingScope.mockResolvedValue('ALL'); // even someone who left all optional email
    const res = await svc.deliverPlatformEmail({ to: 'Owner <owner@example.com>', subject: 'Renew', html: '<body>Renew soon</body>', stream: 'ACCOUNT' });
    expect(res.ok).toBe(true);
    expect(mockBlockingScope).not.toHaveBeenCalled();
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.html).not.toContain('data-email-unsubscribe');
    expect(mail.html).not.toContain('data-email-subscribe');
    expect(mail.headers || {}).not.toHaveProperty('List-Unsubscribe');
  });

  test('billing email to a user without product updates carries the subscribe link', async () => {
    mockUpdatesStatus.mockResolvedValue({ isUser: true, subscribed: false });
    await svc.deliverPlatformEmail({ to: 'owner@example.com', subject: 'Receipt', html: '<body>Paid</body>', stream: 'ACCOUNT' });
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.html).toContain('Get product updates');
    expect(mail.html).not.toContain('Unsubscribe');
    const token = mail.html.match(/\/e\/p\/([^"]+)"/)[1];
    expect(readPreferenceToken(token)).toEqual({ email: 'owner@example.com', stream: 'PLATFORM_UPDATES', tenantId: null });
    expect(mail.text).toContain('Get product updates');
  });

  test('no subscribe link for addresses that are not platform users', async () => {
    mockUpdatesStatus.mockResolvedValue({ isUser: false, subscribed: false });
    await svc.deliverPlatformEmail({ to: 'someone@example.com', subject: 'x', html: '<body>x</body>', stream: 'ACCOUNT' });
    expect(mockSendMail.mock.calls[0][0].html).not.toContain('data-email-subscribe');
  });

  test('a failed subscription lookup never blocks a billing email', async () => {
    mockUpdatesStatus.mockRejectedValue(new Error('db down'));
    const res = await svc.deliverPlatformEmail({ to: 'owner@example.com', subject: 'x', html: 'x', stream: 'ACCOUNT' });
    expect(res.ok).toBe(true);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  test('mandatory (maintenance) emails ignore every unsubscribe', async () => {
    mockBlockingScope.mockResolvedValue('ALL');
    const res = await svc.deliverPlatformEmail({ to: 'gone@example.com', subject: 'Maintenance', html: 'x', stream: 'PLATFORM_UPDATES', mandatory: true });
    expect(res.ok).toBe(true);
    expect(res.suppressed).toBeUndefined();
    expect(mockBlockingScope).not.toHaveBeenCalled();
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  test('optional emails carry the unsubscribe footer and one-click headers', async () => {
    await svc.deliverPlatformEmail({ to: 'Owner <owner@example.com>', subject: 'Invite', html: '<body>Join</body>', stream: 'PROJECT_INVITES' });
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.html).toContain('Unsubscribe or choose which emails you get');
    expect(mail.html).not.toContain('data-email-subscribe');
    expect(mail.headers['List-Unsubscribe']).toMatch(/^<https?:\/\/.+\/e\/p\/.+>$/);
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const token = mail.headers['List-Unsubscribe'].split('/e/p/')[1].replace('>', '');
    expect(readPreferenceToken(token)).toEqual({ email: 'owner@example.com', stream: 'PROJECT_INVITES', tenantId: null });
  });

  test('optional email to a user without product updates shows both links', async () => {
    mockUpdatesStatus.mockResolvedValue({ isUser: true, subscribed: false });
    await svc.deliverPlatformEmail({ to: 'a@example.com', subject: 'Invite', html: '<body>Join</body>', stream: 'PROJECT_INVITES' });
    const html = mockSendMail.mock.calls[0][0].html;
    expect(html).toContain('data-email-unsubscribe');
    expect(html).toContain('data-email-subscribe');
  });

  test('does not send optional email to an address that unsubscribed', async () => {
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

  test('fails closed (retryable) when the unsubscribe check for an optional email errors', async () => {
    mockBlockingScope.mockRejectedValue(new Error('db down'));
    const res = await svc.deliverPlatformEmail({ to: 'a@example.com', subject: 'x', html: 'x', stream: 'PROJECT_INVITES' });
    expect(res.ok).toBe(false);
    expect(res.transient).toBe(true);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  test('TEST emails skip the check and the footer', async () => {
    await svc.deliverPlatformEmail({ to: 'admin@example.com', subject: 'x', html: 'x', stream: 'TEST' });
    expect(mockBlockingScope).not.toHaveBeenCalled();
    expect(mockUpdatesStatus).not.toHaveBeenCalled();
    expect(mockSendMail.mock.calls[0][0].html).toBe('x');
  });
});

describe('EmailService: organization emails (invoices, receipts, reminders)', () => {
  const svc = new EmailService({ maxRetries: 0, retryBaseDelayMs: 1 });

  beforeEach(() => {
    mockSendMail.mockReset().mockResolvedValue({ messageId: 'm1' });
    mockBlockingScope.mockReset().mockResolvedValue('ORG');
    mockUpdatesStatus.mockReset().mockResolvedValue({ isUser: true, subscribed: false });
    mockRecordLog.mockReset();
  });

  test('are always sent, with no unsubscribe or platform subscribe link', async () => {
    const res = await svc.sendTenantEmail({ tenantId: 'tenant-1', eventType: 'PAYMENT_RECEIPT', to: 'client@example.com', subject: 'Receipt', html: '<body>Paid</body>' });
    expect(res.sent).toBe(true);
    expect(res.suppressed).toBeUndefined();
    expect(mockBlockingScope).not.toHaveBeenCalled();
    const mail = mockSendMail.mock.calls[0][0];
    expect(mail.html).not.toContain('data-email-unsubscribe');
    expect(mail.html).not.toContain('data-email-subscribe');
    expect(mail.headers || {}).not.toHaveProperty('List-Unsubscribe');
  });
});

describe('preferences: billing can\'t be switched off; subscribing records consent', () => {
  beforeEach(() => {
    mockRecordConsent.mockReset();
    mockAddPlatformUpdates.mockReset();
    mockBlockingScope.mockReset().mockResolvedValue('ACCOUNT');
  });

  test('billing streams are mandatory', async () => {
    expect(isMandatoryStream('ACCOUNT')).toBe(true);
    expect(isMandatoryStream('ORG')).toBe(true);
    expect(isMandatoryStream('PLATFORM_UPDATES')).toBe(false);
    expect(isMandatoryStream('PROJECT_INVITES')).toBe(false);
    expect(await EmailPreferencesService.blockedBy('a@example.com', 'ACCOUNT')).toBeNull();
    expect(await EmailPreferencesService.blockedBy('a@example.com', 'ORG', 'tenant-1')).toBeNull();
  });

  test('old billing unsubscribe links (and one-click) change nothing', async () => {
    await EmailPreferencesService.apply({ email: 'a@example.com', stream: 'ACCOUNT', tenantId: null }, 'stream');
    await EmailPreferencesService.apply({ email: 'a@example.com', stream: 'ORG', tenantId: 'tenant-1' }, 'stream');
    expect(mockSuppressionModel.add).not.toHaveBeenCalled();
  });

  test('subscribing to product updates records consent', async () => {
    await EmailPreferencesService.apply({ email: 'a@example.com', stream: 'PLATFORM_UPDATES', tenantId: null }, 'subscribe-updates');
    expect(mockRecordConsent).toHaveBeenCalledWith('a@example.com', null, 'LINK');
    await EmailPreferencesService.setStream('a@example.com', 'PLATFORM_UPDATES', null, true, { userId: 'u1', source: 'SETTINGS' });
    expect(mockRecordConsent).toHaveBeenLastCalledWith('a@example.com', 'u1', 'SETTINGS');
    await EmailPreferencesService.setStream('a@example.com', 'PLATFORM_UPDATES', null, false, { userId: 'u1' });
    expect(mockAddPlatformUpdates).toHaveBeenCalledWith('a@example.com', 'u1');
  });

  test('subscribe footer is subtle and placed before </body>', () => {
    const html = addSubscribeFooter('<html><body><p>Hi</p></body></html>', 'https://x/e/p/t');
    expect(html.indexOf('data-email-subscribe')).toBeLessThan(html.indexOf('</body>'));
    expect(html).toContain('Get product updates');
  });
});

describe('maintenance broadcasts', () => {
  const base: any = {
    id: 'b1', subject: 'Scheduled maintenance', preheader: null, htmlBody: '<p>Hello {{first_name}}</p>', fromName: null, replyTo: null,
  };
  const recipient = { token: 'tok123', firstName: 'Jane', email: 'jane@example.com', organization: 'Acme', timeZone: null };

  test('are always sent and carry no unsubscribe link', () => {
    expect(isAlwaysSend('MAINTENANCE')).toBe(true);
    expect(isAlwaysSend('NOTICE')).toBe(false);
    const html = renderBroadcastEmail({ broadcast: { ...base, category: 'MAINTENANCE' }, recipient });
    expect(html).not.toContain('/e/u/');
    expect(html).toContain('Maintenance notices are sent to every user');
  });

  test('other broadcasts keep the unsubscribe link', () => {
    const html = renderBroadcastEmail({ broadcast: { ...base, category: 'ANNOUNCEMENT' }, recipient });
    expect(html).toContain('/e/u/tok123');
    expect(html).toContain('Unsubscribe from product updates');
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
