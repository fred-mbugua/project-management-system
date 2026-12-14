jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  pool: { end: jest.fn() },
  withTransaction: jest.fn(),
}));
jest.mock('../src/utils/logger', () => {
  const child = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: { child: () => child, ...child } };
});
jest.mock('node-cron', () => ({ __esModule: true, default: { schedule: jest.fn() } }));
jest.mock('../src/services/push.service', () => ({
  PushService: { sendToUser: jest.fn() },
}));
jest.mock('../src/models/userNotification.model', () => ({
  UserNotificationModel: { create: jest.fn(), setPushStatus: jest.fn() },
  NotificationPreferenceModel: { findByUser: jest.fn(), upsert: jest.fn((p: any) => Promise.resolve(p)) },
  NotificationLookupModel: {
    findActiveTenantUsers: jest.fn(),
    findInvoiceSummary: jest.fn(),
    findPaymentSummary: jest.fn(),
    findTaskSummary: jest.fn(),
    findActiveProjectMemberIds: jest.fn(),
    findTasksNeedingReminder: jest.fn(),
    findProjectsNeedingReminder: jest.fn(),
  },
  PushDeviceTokenModel: { purgeStale: jest.fn() },
}));

import {
  UserNotificationService,
  isWithinQuietHours,
  isSnoozed,
  resolveTypeSetting,
} from '../src/services/userNotification.service';
import {
  UserNotificationModel,
  NotificationPreferenceModel,
  NotificationLookupModel,
  NotificationPreferencesRow,
} from '../src/models/userNotification.model';
import { PushService } from '../src/services/push.service';

const basePrefs = (over: Partial<NotificationPreferencesRow> = {}): NotificationPreferencesRow => ({
  userId: 'u1',
  notificationsEnabled: true,
  pushEnabled: true,
  typeSettings: {},
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
  timezone: 'UTC',
  mutedUntil: null,
  ...over,
});

const input = {
  tenantId: 't1',
  type: 'PAYMENT_RECEIVED' as const,
  title: 'Payment received',
  body: 'KES 1,000',
  url: '/invoices/i1',
  dedupeKey: 'payment:p1',
};

beforeEach(() => {
  (UserNotificationModel.create as jest.Mock).mockResolvedValue({ id: 'n1' });
  (PushService.sendToUser as jest.Mock).mockResolvedValue({ attempted: 1, delivered: 1, pruned: 0 });
});

describe('Quiet hours & snooze', () => {
  test('handles windows that wrap past midnight', () => {
    const prefs = basePrefs({ quietHoursEnabled: true, quietHoursStart: '22:00', quietHoursEnd: '07:00' });
    expect(isWithinQuietHours(prefs, new Date('2026-12-14T23:30:00Z'))).toBe(true);
    expect(isWithinQuietHours(prefs, new Date('2026-12-14T06:59:00Z'))).toBe(true);
    expect(isWithinQuietHours(prefs, new Date('2026-12-14T07:00:00Z'))).toBe(false);
    expect(isWithinQuietHours(prefs, new Date('2026-12-14T12:00:00Z'))).toBe(false);
  });

  test('handles same-day windows and the user time zone', () => {
    const prefs = basePrefs({
      quietHoursEnabled: true,
      quietHoursStart: '12:00',
      quietHoursEnd: '14:00',
      timezone: 'Africa/Nairobi', // UTC+3
    });
    expect(isWithinQuietHours(prefs, new Date('2026-12-14T09:30:00Z'))).toBe(true); // 12:30 local
    expect(isWithinQuietHours(prefs, new Date('2026-12-14T12:30:00Z'))).toBe(false); // 15:30 local
  });

  test('disabled quiet hours never suppress', () => {
    expect(isWithinQuietHours(basePrefs(), new Date('2026-12-14T23:30:00Z'))).toBe(false);
  });

  test('snooze only applies until the expiry time', () => {
    const now = new Date('2026-12-14T10:00:00Z');
    expect(isSnoozed(basePrefs({ mutedUntil: new Date('2026-12-14T11:00:00Z') }), now)).toBe(true);
    expect(isSnoozed(basePrefs({ mutedUntil: new Date('2026-12-14T09:00:00Z') }), now)).toBe(false);
  });
});

describe('Per-type settings', () => {
  test('falls back to defaults and honours saved choices', () => {
    expect(resolveTypeSetting(basePrefs(), 'TASK_ASSIGNED')).toEqual({ inApp: true, push: true });
    const prefs = basePrefs({ typeSettings: { TASK_ASSIGNED: { push: false } } });
    expect(resolveTypeSetting(prefs, 'TASK_ASSIGNED')).toEqual({ inApp: true, push: false });
  });

  test('SYSTEM messages cannot be turned off per type', () => {
    const prefs = basePrefs({ typeSettings: { SYSTEM: { inApp: false, push: false } } });
    expect(resolveTypeSetting(prefs, 'SYSTEM')).toEqual({ inApp: true, push: true });
  });
});

describe('notifyUser dispatch rules', () => {
  test('stores and pushes when everything is enabled', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs());
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(out).toMatchObject({ stored: true, pushed: true });
    expect(UserNotificationModel.create).toHaveBeenCalledWith(expect.objectContaining({ inApp: true, dedupeKey: 'payment:p1' }));
    expect(PushService.sendToUser).toHaveBeenCalledWith('u1', expect.objectContaining({ notificationId: 'n1' }));
    expect(UserNotificationModel.setPushStatus).toHaveBeenCalledWith('n1', 'SENT');
  });

  test('master switch off stops everything', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs({ notificationsEnabled: false }));
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(out.reason).toBe('disabled');
    expect(UserNotificationModel.create).not.toHaveBeenCalled();
    expect(PushService.sendToUser).not.toHaveBeenCalled();
  });

  test('type with both channels off is skipped', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(
      basePrefs({ typeSettings: { PAYMENT_RECEIVED: { inApp: false, push: false } } })
    );
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(out.reason).toBe('type-disabled');
    expect(UserNotificationModel.create).not.toHaveBeenCalled();
  });

  test('push-only type is recorded hidden from the inbox and still pushed', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(
      basePrefs({ typeSettings: { PAYMENT_RECEIVED: { inApp: false, push: true } } })
    );
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(UserNotificationModel.create).toHaveBeenCalledWith(expect.objectContaining({ inApp: false }));
    expect(out).toMatchObject({ stored: false, pushed: true });
  });

  test('duplicate dedupe key sends nothing', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs());
    (UserNotificationModel.create as jest.Mock).mockResolvedValue(null);
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(out.reason).toBe('duplicate');
    expect(PushService.sendToUser).not.toHaveBeenCalled();
  });

  test('snoozed user gets the inbox entry but no push', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(
      basePrefs({ mutedUntil: new Date(Date.now() + 3600_000) })
    );
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(out).toMatchObject({ stored: true, pushed: false, reason: 'push-suppressed' });
    expect(PushService.sendToUser).not.toHaveBeenCalled();
    expect(UserNotificationModel.setPushStatus).toHaveBeenCalledWith('n1', 'SKIPPED');
  });

  test('push switch off keeps in-app only', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs({ pushEnabled: false }));
    const out = await UserNotificationService.notifyUser('u1', input);
    expect(out).toMatchObject({ stored: true, pushed: false });
    expect(PushService.sendToUser).not.toHaveBeenCalled();
  });

  test('SYSTEM test messages bypass snooze and the master switch', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(
      basePrefs({ notificationsEnabled: false, mutedUntil: new Date(Date.now() + 3600_000) })
    );
    const out = await UserNotificationService.notifyUser('u1', { ...input, type: 'SYSTEM', dedupeKey: null });
    expect(out.pushed).toBe(true);
  });

  test('no registered devices is recorded as NO_DEVICE', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs());
    (PushService.sendToUser as jest.Mock).mockResolvedValue({ attempted: 0, delivered: 0, pruned: 0 });
    await UserNotificationService.notifyUser('u1', input);
    expect(UserNotificationModel.setPushStatus).toHaveBeenCalledWith('n1', 'NO_DEVICE');
  });
});

describe('Event triggers', () => {
  test('payment alerts go only to users who can view invoices', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs());
    (NotificationLookupModel.findInvoiceSummary as jest.Mock).mockResolvedValue({
      id: 'i1', invoice_number: 'INV-001', total_amount: '5000', balance_due: '0', status: 'PAID', currency: 'KES', client_name: 'Acme',
    });
    (NotificationLookupModel.findPaymentSummary as jest.Mock).mockResolvedValue({ id: 'p1', amount: '5000', payment_method: 'MPESA_STK' });
    (NotificationLookupModel.findActiveTenantUsers as jest.Mock).mockResolvedValue([
      { id: 'owner', role: 'TENANT_OWNER', permissions: null },
      { id: 'acct', role: 'ACCOUNTANT', permissions: null },
      { id: 'dev', role: 'TEAM_MEMBER', permissions: null },
    ]);

    await UserNotificationService.onPaymentReceived({ tenantId: 't1', invoiceId: 'i1', paymentId: 'p1', trigger: 'PAYMENT_RECEIVED' });

    const notified = (UserNotificationModel.create as jest.Mock).mock.calls.map((c) => c[0].userId);
    expect(notified.sort()).toEqual(['acct', 'owner']);
    const first = (UserNotificationModel.create as jest.Mock).mock.calls[0][0];
    expect(first.title).toContain('Payment received');
    expect(first.body).toContain('fully paid');
    expect(first.dedupeKey).toBe('payment:p1');
  });

  test('task assignment skips self-assignment', async () => {
    (NotificationLookupModel.findTaskSummary as jest.Mock).mockResolvedValue({
      id: 'tk1', tenant_id: 't1', project_id: 'pr1', title: 'Design', assigned_to_id: 'u1', priority: 'HIGH', project_name: 'Site',
    });
    await UserNotificationService.onTaskAssigned({ taskId: 'tk1', assignedById: 'u1' });
    expect(UserNotificationModel.create).not.toHaveBeenCalled();
  });

  test('deadline sweep sends due-soon task and project reminders with stage dedupe keys', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs());
    const soon = new Date(Date.now() + 5 * 3600_000).toISOString();
    const inFiveDays = new Date(Date.now() + 5 * 86400_000).toISOString();
    (NotificationLookupModel.findTasksNeedingReminder as jest.Mock).mockResolvedValue([
      { id: 'tk1', tenant_id: 't1', project_id: 'pr1', title: 'Design', due_date: soon, assigned_to_id: 'dev', project_name: 'Site' },
    ]);
    (NotificationLookupModel.findProjectsNeedingReminder as jest.Mock).mockResolvedValue([
      { id: 'pr1', tenant_id: 't1', name: 'Site', code: 'P-1', end_date: inFiveDays, status: 'IN_PROGRESS' },
    ]);
    (NotificationLookupModel.findActiveTenantUsers as jest.Mock).mockResolvedValue([{ id: 'owner', role: 'TENANT_OWNER' }]);
    (NotificationLookupModel.findActiveProjectMemberIds as jest.Mock).mockResolvedValue(['dev', 'owner']);

    const res = await UserNotificationService.runDeadlineReminders();
    expect(res).toEqual({ taskReminders: 1, projectReminders: 2 });

    const keys = (UserNotificationModel.create as jest.Mock).mock.calls.map((c) => c[0].dedupeKey);
    expect(keys[0]).toMatch(/^task-due-soon:tk1:/);
    expect(keys.slice(1).every((k: string) => /^project-deadline:pr1:.*:7d$/.test(k))).toBe(true);
  });
});

describe('Preference updates', () => {
  test('ignores invalid times and time zones, clamps snooze', async () => {
    (NotificationPreferenceModel.findByUser as jest.Mock).mockResolvedValue(basePrefs());
    const before = Date.now();
    const saved = await UserNotificationService.updatePreferences('u1', {
      quietHoursStart: '25:00',
      quietHoursEnd: '06:30',
      timezone: 'Not/AZone',
      snoozeHours: 1000,
      typeSettings: { TASK_ASSIGNED: { push: false }, BOGUS: { push: false }, SYSTEM: { push: false } },
    });
    expect(saved.quietHoursStart).toBe('22:00');
    expect(saved.quietHoursEnd).toBe('06:30');
    expect(saved.timezone).toBe('UTC');
    expect(saved.mutedUntil!.getTime() - before).toBeLessThanOrEqual(168 * 3600_000 + 1000);
    expect(saved.typeSettings).toEqual({ TASK_ASSIGNED: { inApp: true, push: false } });
  });
});
