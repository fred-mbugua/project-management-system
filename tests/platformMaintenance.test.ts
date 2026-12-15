// Platform maintenance windows: unit tests (no database, no network)

import fs from 'fs';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ejs = require('ejs');
import { maintenanceState, MaintenanceWindow } from '../src/models/platformMaintenance.model';
import {
  parseMaintenanceInput,
  isBlockedDuringLockdown,
  buildMaintenanceEmailBody,
  formatDuration,
  lockdownMessage,
  previewBroadcastInput,
} from '../src/services/platformMaintenance.service';
import { personalize, renderBroadcastEmail } from '../src/services/broadcast.service';
import { formatUtc, formatInZone, replaceTimeTokens } from '../src/utils/zonedTime';

const HOUR = 3_600_000;

/** The browser posts local "YYYY-MM-DDTHH:MM" plus getTimezoneOffset(); use UTC (offset 0) here. */
function local(d: Date): string {
  return d.toISOString().slice(0, 16);
}

function windowAt(startOffsetMs: number, durationMs: number, extra: Partial<MaintenanceWindow> = {}): MaintenanceWindow {
  const startsAt = new Date(Date.now() + startOffsetMs);
  return {
    id: 'w1',
    title: 'Database upgrade',
    descriptionHtml: '<p>Moving to faster servers.</p>',
    startsAt,
    endsAt: new Date(startsAt.getTime() + durationMs),
    lockWrites: true,
    noticeHours: 24,
    emailEnabled: false,
    emailSubject: null,
    emailAudience: 'ALL_USERS',
    emailAudienceFilters: {},
    emailRespectUnsubscribes: true,
    emailBroadcastId: null,
    emailSentAt: null,
    cancelledAt: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

describe('maintenanceState', () => {
  it('derives the state from the window times', () => {
    expect(maintenanceState(windowAt(HOUR, HOUR))).toBe('UPCOMING');
    expect(maintenanceState(windowAt(-HOUR, 2 * HOUR))).toBe('ACTIVE');
    expect(maintenanceState(windowAt(-2 * HOUR, HOUR))).toBe('COMPLETED');
    expect(maintenanceState(windowAt(-HOUR, 2 * HOUR, { cancelledAt: new Date() }))).toBe('CANCELLED');
  });
});

describe('parseMaintenanceInput', () => {
  const base = () => ({
    title: 'Database upgrade',
    startsAt: local(new Date(Date.now() + HOUR)),
    endsAt: local(new Date(Date.now() + 3 * HOUR)),
    tzOffset: '0',
    descriptionHtml: '<p>Hello</p><script>alert(1)</script>',
    lockWrites: '1',
    noticeHours: '12',
  });

  it('parses a valid window, sanitises the description and reads the options', () => {
    const { input, error } = parseMaintenanceInput(base());
    expect(error).toBeUndefined();
    expect(input!.title).toBe('Database upgrade');
    expect(input!.descriptionHtml).toBe('<p>Hello</p>');
    expect(input!.lockWrites).toBe(true);
    expect(input!.noticeHours).toBe(12);
    expect(input!.emailEnabled).toBe(false);
    expect(input!.endsAt.getTime() - input!.startsAt.getTime()).toBe(2 * HOUR);
  });

  it('prefers the exact UTC instant sent by the browser (daylight-saving safe)', () => {
    const { input } = parseMaintenanceInput({
      ...base(),
      startsAt: '2099-03-30T10:00',
      endsAt: '2099-03-30T12:00',
      tzOffset: '0', // today's offset, which may differ from the offset on the chosen date
      startsAtUtc: '2099-03-30T09:00:00.000Z',
      endsAtUtc: '2099-03-30T11:00:00.000Z',
    });
    expect(input!.startsAt.toISOString()).toBe('2099-03-30T09:00:00.000Z');
    expect(input!.endsAt.toISOString()).toBe('2099-03-30T11:00:00.000Z');
  });

  it('falls back to the browser timezone offset', () => {
    // Nairobi is UTC+3: getTimezoneOffset() = -180. 10:00 local = 07:00 UTC.
    const { input } = parseMaintenanceInput({ ...base(), startsAt: '2099-01-01T10:00', endsAt: '2099-01-01T12:00', tzOffset: '-180' });
    expect(input!.startsAt.toISOString()).toBe('2099-01-01T07:00:00.000Z');
  });

  it('rejects missing titles, bad times and over-long windows', () => {
    expect(parseMaintenanceInput({ ...base(), title: '' }).error).toMatch(/title/);
    expect(parseMaintenanceInput({ ...base(), startsAt: '' }).error).toMatch(/starts/);
    expect(parseMaintenanceInput({ ...base(), endsAt: base().startsAt }).error).toMatch(/after the start/);
    expect(parseMaintenanceInput({ ...base(), endsAt: local(new Date(Date.now() + 20 * 24 * HOUR)) }).error).toMatch(/at most/);
    expect(parseMaintenanceInput({ ...base(), startsAt: local(new Date(Date.now() - 2 * HOUR)) }).error).toMatch(/in the past/);
  });

  it('keeps the original start of a window that is already running', () => {
    const existing = windowAt(-HOUR, 2 * HOUR);
    const { input, error } = parseMaintenanceInput(
      { ...base(), startsAt: local(new Date(Date.now() - 5 * HOUR)), endsAt: local(new Date(Date.now() + 4 * HOUR)) },
      { existing }
    );
    expect(error).toBeUndefined();
    expect(input!.startsAt.getTime()).toBe(existing.startsAt.getTime());
  });

  it('requires a role when emailing selected roles, and filters unknown roles', () => {
    expect(parseMaintenanceInput({ ...base(), emailEnabled: '1', audience: 'CUSTOM_ROLES' }).error).toMatch(/role/);
    const { input } = parseMaintenanceInput({ ...base(), emailEnabled: '1', audience: 'CUSTOM_ROLES', roles: ['TENANT_OWNER', 'HACKER'] });
    expect(input!.emailAudienceFilters.roles).toEqual(['TENANT_OWNER']);
  });

  it('lets the admin reach unsubscribed users for this service notice', () => {
    expect(parseMaintenanceInput({ ...base(), emailEnabled: '1' }).input!.emailRespectUnsubscribes).toBe(true);
    expect(parseMaintenanceInput({ ...base(), emailEnabled: '1', ignoreUnsubscribes: '1' }).input!.emailRespectUnsubscribes).toBe(false);
  });
});

describe('isBlockedDuringLockdown', () => {
  it('blocks create / edit / delete requests', () => {
    expect(isBlockedDuringLockdown('POST', '/projects')).toBe(true);
    expect(isBlockedDuringLockdown('POST', '/invoices/abc/edit')).toBe(true);
    expect(isBlockedDuringLockdown('POST', '/clients/abc/delete?x=1')).toBe(true);
    expect(isBlockedDuringLockdown('PUT', '/projects/abc')).toBe(true);
    expect(isBlockedDuringLockdown('DELETE', '/projects/abc')).toBe(true);
    expect(isBlockedDuringLockdown('POST', '/auth/register')).toBe(true);
    expect(isBlockedDuringLockdown('POST', '/pay/token/mpesa-stk')).toBe(true);
    expect(isBlockedDuringLockdown('POST', '/profile/password')).toBe(true);
  });

  it('blocks pages whose only purpose is creating or editing', () => {
    expect(isBlockedDuringLockdown('GET', '/projects/new')).toBe(true);
    expect(isBlockedDuringLockdown('GET', '/invoices/abc/edit/')).toBe(true);
  });

  it('keeps reading, sign-in, provider callbacks, unsubscribe and notifications open', () => {
    expect(isBlockedDuringLockdown('GET', '/projects')).toBe(false);
    expect(isBlockedDuringLockdown('GET', '/invoices/abc')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/auth/login')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/auth/logout')).toBe(false);
    expect(isBlockedDuringLockdown('GET', '/auth/google/callback')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/api/payments/stk/callback')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/subscription/mpesa-callback')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/e/u/token123')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/notifications/read-all')).toBe(false);
    expect(isBlockedDuringLockdown('POST', '/analytics/consent')).toBe(false);
  });
});

describe('maintenance email and formatting', () => {
  it('formats times for any time zone, with UTC as the fallback', () => {
    const d = new Date('2026-12-16T19:00:00Z');
    expect(formatUtc(d)).toBe('Wed, 16 Dec 2026, 19:00 UTC');
    expect(formatInZone(d, null)).toBe('Wed, 16 Dec 2026, 19:00 UTC');
    expect(formatInZone(d, 'Not/AZone')).toBe('Wed, 16 Dec 2026, 19:00 UTC');
    expect(formatInZone(d, 'Africa/Nairobi')).toMatch(/^Wed, 16 Dec 2026, 22:00 .*\(Africa\/Nairobi\) · 19:00 UTC$/);
    expect(formatInZone(d, 'America/Los_Angeles')).toMatch(/^Wed, 16 Dec 2026, 11:00 .*\(America\/Los Angeles\) · 19:00 UTC$/);
    // Crosses the date line: already Thursday in Auckland
    expect(formatInZone(d, 'Pacific/Auckland')).toMatch(/^Thu, 17 Dec 2026, 08:00 /);
    // Summer time is applied for the date itself, not today's offset
    expect(formatInZone(new Date('2026-07-01T12:00:00Z'), 'Europe/London')).toMatch(/13:00/);
    expect(formatInZone(new Date('2026-12-01T12:00:00Z'), 'Europe/London')).toMatch(/12:00/);
    expect(formatDuration(new Date(0), new Date(90 * 60_000))).toBe('1 hour 30 minutes');
    expect(formatDuration(new Date(0), new Date(26 * HOUR))).toBe('1 day 2 hours');
  });

  it('explains the period, the read-only impact and includes the description', () => {
    const w = windowAt(HOUR, 2 * HOUR, { title: 'Upgrade <b>', descriptionHtml: '<p>We are moving to <strong>faster</strong> servers.</p>' });
    const html = buildMaintenanceEmailBody(w);
    expect(html).toContain('Upgrade &lt;b&gt;');
    expect(html).toContain(`{{time:${w.startsAt.toISOString()}}}`);
    expect(html).toContain(`{{time:${w.endsAt.toISOString()}}}`);
    expect(html).toContain('2 hours');
    expect(html).toContain('Read-only');
    expect(html).toContain('<strong>faster</strong>');
    expect(html).toContain('{{first_name}}');
    expect(buildMaintenanceEmailBody({ ...w, lockWrites: false })).not.toContain('Read-only');
  });

  it('becomes a MAINTENANCE broadcast with a default subject', () => {
    const w = windowAt(HOUR, HOUR, { emailEnabled: true });
    const b = previewBroadcastInput(w);
    expect(b.category).toBe('MAINTENANCE');
    expect(b.subject).toBe('Scheduled maintenance: Database upgrade');
    expect(b.audience).toBe('ALL_USERS');
  });

  it('tells blocked users until when', () => {
    const end = new Date('2026-12-16T19:00:00Z');
    expect(lockdownMessage(end)).toContain('19:00 UTC');
    expect(lockdownMessage(null)).toMatch(/maintenance is underway/);
  });
});

describe('maintenance banner partial', () => {
  const file = path.join(__dirname, '..', 'src/views/partials/platform-maintenance-banner.ejs');
  const template = ejs.compile(fs.readFileSync(file, 'utf8'), { filename: file });
  const helpers = { formatUtc, formatMaintenanceDuration: formatDuration };

  it('renders nothing when no maintenance is live', () => {
    const html = template({ ...helpers, platformMaintenance: { active: null, upcoming: null, lockdown: false, lockdownEndsAt: null } });
    expect(html.trim()).toBe('');
  });

  it('locks the page for users during a halting window, but not for platform admins', () => {
    const w = windowAt(-HOUR, 2 * HOUR);
    const live = { active: w, upcoming: null, lockdown: true, lockdownEndsAt: w.endsAt };
    const user = template({ ...helpers, platformMaintenance: live, currentUser: { role: 'TENANT_OWNER' } });
    expect(user).toContain('data-lock="1"');
    expect(user).toContain('Creating, editing and deleting are paused');
    expect(user).toContain('Moving to faster servers');
    expect(user).not.toContain('data-dismiss-maintenance');

    const admin = template({ ...helpers, platformMaintenance: live, currentUser: { role: 'SUPER_ADMIN' } });
    expect(admin).toContain('data-lock="0"');
    expect(admin).toContain('/admin/maintenance');
  });

  it('shows a dismissible advance notice before the window starts', () => {
    const w = windowAt(2 * HOUR, HOUR);
    const html = template({ ...helpers, platformMaintenance: { active: null, upcoming: w, lockdown: false, lockdownEndsAt: null } });
    expect(html).toContain('Scheduled maintenance: Database upgrade');
    expect(html).toContain('data-dismiss-maintenance');
    expect(html).toContain('will be paused');
    expect(html).toContain('data-lock="0"');
  });
});

describe('per-recipient times in emails', () => {
  const start = new Date('2026-12-16T19:00:00Z');
  const w = windowAt(HOUR, HOUR, { startsAt: start, endsAt: new Date(start.getTime() + HOUR), emailEnabled: true });

  it('shows each recipient the window in their own zone, and UTC when unknown', () => {
    const body = previewBroadcastInput(w).htmlBody;
    const tokyo = personalize(body, { firstName: 'Aiko', timeZone: 'Asia/Tokyo' });
    expect(tokyo).toContain('Thu, 17 Dec 2026, 04:00');
    expect(tokyo).toContain('19:00 UTC');
    const unknown = personalize(body, { firstName: 'Sam' });
    expect(unknown).toContain('Wed, 16 Dec 2026, 19:00 UTC');
    expect(unknown).not.toContain('{{time:');
  });

  it('resolves tokens in the rendered email and escapes the result', () => {
    const html = renderBroadcastEmail({
      broadcast: previewBroadcastInput(w),
      recipient: { firstName: 'Ana', email: 'ana@example.com', timeZone: 'America/Sao_Paulo' },
      forPreview: true,
    });
    expect(html).toContain('16:00');
    expect(html).toContain('(America/Sao Paulo)');
    expect(replaceTimeTokens('{{time:not-a-date}}')).toBe('{{time:not-a-date}}');
  });
});
