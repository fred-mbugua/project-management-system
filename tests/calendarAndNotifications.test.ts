import fs from 'fs';
import path from 'path';
import { encryptSecret, decryptSecret, maskSecret, generateSecureToken } from '../src/utils/crypto';
import {
  buildIcsCalendar,
  buildGoogleCalendarAddUrl,
  buildOutlookCalendarAddUrl,
  escapeIcsText,
  foldIcsLine,
} from '../src/utils/ics';
import {
  normalizeWhatsAppPhone,
  sanitizeGraphApiVersion,
  buildPlatformInvoiceReminderMessage,
  buildTenantCustomInvoiceReminderMessage,
} from '../src/services/whatsapp.service';
import { NotificationQuotaService } from '../src/services/notificationQuota.service';
import { SubscriptionModel } from '../src/models/subscription.model';
import { NotificationModel } from '../src/models/notification.model';
import PlatformPaymentSettingsModel from '../src/models/platformSettings.model';

describe('Secret Encryption Utility (AES-256-GCM)', () => {
  test('encrypts and decrypts secrets with unique per-record IVs and detects tampering', () => {
    const plain = 'EAAG_super_secret_whatsapp_token_12345';
    const enc1 = encryptSecret(plain);
    const enc2 = encryptSecret(plain);

    expect(enc1).toBeTruthy();
    expect(enc2).toBeTruthy();
    expect(enc1).not.toEqual(plain);
    expect(enc1).not.toEqual(enc2); // Random 96-bit IV guarantees distinct ciphertexts
    expect(enc1!.startsWith('enc:v1:')).toBe(true);

    expect(decryptSecret(enc1)).toBe(plain);
    expect(decryptSecret(enc2)).toBe(plain);

    // Tampered ciphertext must fail closed (return null)
    const tampered = enc1!.slice(0, -4) + 'ffff';
    expect(decryptSecret(tampered)).toBeNull();

    // Mask never leaks full secret
    const masked = maskSecret(enc1);
    expect(masked).toBe('••••2345');
    expect(masked).not.toContain('EAAG');

    // Secure token length
    const tok = generateSecureToken(32);
    expect(tok).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('RFC 5545 iCalendar (.ics) & External Calendar Links', () => {
  test('generates valid VCALENDAR with proper escaping, line folding, and VALARM', () => {
    const ics = buildIcsCalendar({
      calendarName: 'Acme Corp — Operations Calendar',
      events: [
        {
          uid: 'invoice-123@pmerp',
          title: 'Invoice Due: INV-2026-0001, Client; Test',
          description: 'Balance: KES 50,000.00\nPay online at https://app.example.com/pay/abc',
          url: 'https://app.example.com/invoices/123',
          category: 'Invoice',
          start: new Date('2026-12-15T00:00:00.000Z'),
          allDay: true,
          alarmMinutesBefore: 1440,
        },
      ],
    });

    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('VERSION:2.0\r\n');
    expect(ics).toContain('BEGIN:VEVENT\r\n');
    expect(ics).toContain('UID:invoice-123@pmerp\r\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261215\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:20261216\r\n');
    expect(ics).toContain('BEGIN:VALARM\r\n');
    expect(ics).toContain('TRIGGER:-PT1440M\r\n');
    expect(ics).toContain('END:VCALENDAR\r\n');

    expect(escapeIcsText('A, B; C\\D\nE')).toBe('A\\, B\\; C\\\\D\\nE');

    const longLine = 'DESCRIPTION:' + 'x'.repeat(120);
    const folded = foldIcsLine(longLine);
    expect(folded.split('\r\n').every((line) => line.length <= 75)).toBe(true);
  });

  test('builds Google Calendar and Outlook Web deep-link URLs cleanly', () => {
    const start = new Date('2026-12-20T09:00:00.000Z');
    const gUrl = buildGoogleCalendarAddUrl({
      title: 'Site Inspection',
      description: 'Phase 2 review',
      location: 'Nairobi',
      start,
      allDay: true,
    });
    expect(gUrl).toContain('https://calendar.google.com/calendar/render?');
    expect(gUrl).toContain('action=TEMPLATE');
    expect(gUrl).toContain('dates=20261220%2F20261221');

    const oUrl = buildOutlookCalendarAddUrl({
      title: 'Site Inspection',
      description: 'Phase 2 review',
      start,
      allDay: true,
    });
    expect(oUrl).toContain('https://outlook.live.com/calendar/0/deeplink/compose?');
    expect(oUrl).toContain('allday=true');
  });
});

describe('WhatsApp Cloud API Helpers & Platform Automated Template', () => {
  test('normalizes Kenyan and international phone numbers for Meta Cloud API', () => {
    expect(normalizeWhatsAppPhone('0712 345 678')).toBe('254712345678');
    expect(normalizeWhatsAppPhone('+254 712 345 678')).toBe('254712345678');
    expect(normalizeWhatsAppPhone('712345678')).toBe('254712345678');
    expect(normalizeWhatsAppPhone('+1 (415) 555-2671')).toBe('14155552671');
    expect(normalizeWhatsAppPhone('123')).toBeNull();
    expect(normalizeWhatsAppPhone('')).toBeNull();
  });

  test('sanitizes Graph API version against path injection', () => {
    expect(sanitizeGraphApiVersion('v21.0')).toBe('v21.0');
    expect(sanitizeGraphApiVersion('v20.0')).toBe('v20.0');
    expect(sanitizeGraphApiVersion('../evil/path')).toBe('v21.0');
  });

  test('platform WhatsApp message explicitly identifies automated message, tenant name, and payment link', () => {
    const msg = buildPlatformInvoiceReminderMessage({
      platformName: 'PM & ERP SaaS',
      tenantName: 'Savannah Engineering Ltd',
      clientName: 'Grace Ochieng',
      invoiceNumber: 'INV-2026-0099',
      amountFormatted: 'KES 35,000.00',
      dueDateFormatted: '15 Dec 2026',
      paymentUrl: 'https://app.example.com/pay/tok123',
    });

    expect(msg).toContain('Automated Message');
    expect(msg).toContain('Savannah Engineering Ltd');
    expect(msg).toContain('INV-2026-0099');
    expect(msg).toContain('KES 35,000.00');
    expect(msg).toContain('https://app.example.com/pay/tok123');
    expect(msg).toContain('automated billing notification sent on behalf of Savannah Engineering Ltd');
  });

  test('custom tenant WhatsApp message uses direct tenant branding', () => {
    const msg = buildTenantCustomInvoiceReminderMessage({
      tenantName: 'Savannah Engineering Ltd',
      clientName: 'Grace Ochieng',
      invoiceNumber: 'INV-2026-0099',
      amountFormatted: 'KES 35,000.00',
      dueDateFormatted: '15 Dec 2026',
      paymentUrl: 'https://app.example.com/pay/tok123',
      customNote: 'Call +254700111222 for assistance.',
    });

    expect(msg).not.toContain('[Automated Message via');
    expect(msg).toContain('Savannah Engineering Ltd');
    expect(msg).toContain('https://app.example.com/pay/tok123');
    expect(msg).toContain('Call +254700111222 for assistance.');
  });
});

describe('Per-Package Platform Notification Quota Enforcement', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('blocks platform WhatsApp send when monthly package limit is reached', async () => {
    jest.spyOn(SubscriptionModel, 'getTenantNotificationAllowance').mockResolvedValue({
      billingMode: 'SUBSCRIPTION',
      subscriptionExempt: false,
      planName: 'Starter',
      freePlatformEmailsPerMonth: 50,
      freePlatformWhatsappPerMonth: 20,
    });
    jest.spyOn(NotificationModel, 'countPlatformUsageForMonth').mockResolvedValue(20);
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue({
      payPerDocFreeEmails: 5,
      payPerDocFreeWhatsapp: 0,
    } as any);

    const check = await NotificationQuotaService.checkPlatformQuota('tenant-1', 'WHATSAPP', '2026-12');
    expect(check.allowed).toBe(false);
    expect(check.used).toBe(20);
    expect(check.limit).toBe(20);
    expect(check.remaining).toBe(0);
    expect(check.reason).toContain('20/20');
    expect(check.reason).toContain('Starter');
  });

  test('allows platform email send when under monthly package limit', async () => {
    jest.spyOn(SubscriptionModel, 'getTenantNotificationAllowance').mockResolvedValue({
      billingMode: 'SUBSCRIPTION',
      subscriptionExempt: false,
      planName: 'Professional',
      freePlatformEmailsPerMonth: 250,
      freePlatformWhatsappPerMonth: 100,
    });
    jest.spyOn(NotificationModel, 'countPlatformUsageForMonth').mockResolvedValue(42);
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue({
      payPerDocFreeEmails: 5,
      payPerDocFreeWhatsapp: 0,
    } as any);

    const check = await NotificationQuotaService.checkPlatformQuota('tenant-2', 'EMAIL', '2026-12');
    expect(check.allowed).toBe(true);
    expect(check.remaining).toBe(208);
  });
});

describe('UI Hygiene & DOM Safety for New Calendar and Messaging Views/Scripts', () => {
  const ROOT = process.cwd();

  test('new and modified EJS views contain zero inline CSS or inline JS', () => {
    const views = [
      'src/views/pages/calendar/index.ejs',
      'src/views/pages/admin/notifications.ejs',
      'src/views/pages/admin/plans.ejs',
      'src/views/pages/settings/index.ejs',
      'src/views/pages/invoices/show.ejs',
      'src/views/pages/maintenance/index.ejs',
      'src/views/pages/maintenance/edit.ejs',
    ];

    for (const rel of views) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(content).not.toMatch(/<style\b/i);
      expect(content).not.toMatch(/\bstyle\s*=/i);
      expect(content).not.toMatch(/\bon[a-z]+\s*=/i);
      expect(content).not.toMatch(/javascript:/i);
      const scriptTags = content.match(/<script\b[^>]*>/gi) || [];
      for (const tag of scriptTags) {
        expect(tag).toMatch(/\bsrc\s*=/i);
      }
    }
  });

  test('new and updated frontend JS files contain zero innerHTML/outerHTML/insertAdjacentHTML/alert/confirm', () => {
    const scripts = [
      'public/js/calendar.js',
      'public/js/admin-notifications.js',
      'public/js/settings.js',
      'public/js/invoices-show.js',
      'public/js/admin-plans.js',
    ];

    for (const rel of scripts) {
      const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(content).not.toMatch(/\.innerHTML\s*=/);
      expect(content).not.toMatch(/\.outerHTML\s*=/);
      expect(content).not.toMatch(/insertAdjacentHTML\s*\(/);
      expect(content).not.toMatch(/\b(?:alert|confirm|prompt)\s*\(/);
    }
  });
});
