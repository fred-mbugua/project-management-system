// ══════════════════════════════════════════════════════════════════════
// Notification Controller (Thin HTTP Layer)
// Inbox page & JSON feed, preferences, FCM device registration, test push
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import logger from '../utils/logger';
import {
  UserNotificationService,
  NOTIFICATION_TYPES,
  resolveTypeSetting,
  isSnoozed,
} from '../services/userNotification.service';
import { getWebPushClientConfig, isPushServerConfigured } from '../services/push.service';
import { EmailPreferencesService, EmailStream } from '../services/emailPreferences.service';
import {
  UserNotificationModel,
  PushDeviceTokenModel,
  PushPlatform,
  NotificationPreferencesRow,
} from '../models/userNotification.model';

const ctrlLogger = logger.child('NotificationController');

const VALID_PLATFORMS: PushPlatform[] = ['web', 'android', 'ios', 'desktop'];

function serializePreferences(prefs: NotificationPreferencesRow) {
  return {
    notificationsEnabled: prefs.notificationsEnabled,
    pushEnabled: prefs.pushEnabled,
    quietHoursEnabled: prefs.quietHoursEnabled,
    quietHoursStart: prefs.quietHoursStart,
    quietHoursEnd: prefs.quietHoursEnd,
    timezone: prefs.timezone,
    mutedUntil: isSnoozed(prefs) ? prefs.mutedUntil : null,
    types: NOTIFICATION_TYPES.map((t) => ({
      type: t.type,
      label: t.label,
      description: t.description,
      icon: t.icon,
      audience: t.audience,
      configurable: t.configurable,
      ...resolveTypeSetting(prefs, t.type),
    })),
  };
}

function toBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1' || value === 'on') return true;
  if (value === 'false' || value === '0' || value === 'off') return false;
  return undefined;
}

export class NotificationController {
  showInbox = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.user!.id;
      const [prefs, devices, emailPrefs] = await Promise.all([
        UserNotificationService.getPreferences(userId),
        PushDeviceTokenModel.findByUser(userId),
        EmailPreferencesService.status(req.user!.email),
      ]);
      res.render('pages/notifications/index', {
        title: 'Notifications',
        preferences: serializePreferences(prefs),
        devices: devices.map((d) => ({
          id: d.id,
          platform: d.platform,
          deviceLabel: d.deviceLabel,
          lastSeenAt: d.lastSeenAt,
        })),
        pushServerReady: isPushServerConfigured(),
        webPushReady: !!getWebPushClientConfig(),
        activeTab: req.query.tab === 'settings' ? 'settings' : 'inbox',
        emailPrefs,
        userEmail: req.user!.email,
      });
    } catch (error) {
      ctrlLogger.error('Error rendering notifications page', { error: String(error) });
      next(error);
    }
  };

  feed = async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const limit = Math.min(Math.max(parseInt(String(req.query.limit || '15'), 10) || 15, 1), 50);
      const offset = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);
      const unreadOnly = req.query.unread === '1';
      const [items, unreadCount, total] = await Promise.all([
        UserNotificationModel.listForUser(userId, { limit, offset, unreadOnly }),
        UserNotificationModel.countForUser(userId, true),
        UserNotificationModel.countForUser(userId, unreadOnly),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        unreadCount,
        total,
        hasMore: offset + items.length < total,
        items: items.map((n) => ({
          id: n.id,
          type: n.type,
          title: n.title,
          body: n.body,
          url: n.url,
          read: !!n.readAt,
          createdAt: n.createdAt,
        })),
      });
    } catch (error) {
      ctrlLogger.error('Error loading notification feed', { error: String(error) });
      res.status(500).json({ success: false, error: 'Could not load notifications.' });
    }
  };

  unreadCount = async (req: Request, res: Response): Promise<void> => {
    try {
      const unreadCount = await UserNotificationModel.countForUser(req.user!.id, true);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, unreadCount });
    } catch {
      res.status(500).json({ success: false });
    }
  };

  markRead = async (req: Request, res: Response): Promise<void> => {
    const ok = await UserNotificationModel.markRead(req.user!.id, String(req.params.id));
    res.status(ok ? 200 : 404).json({ success: ok });
  };

  markAllRead = async (req: Request, res: Response): Promise<void> => {
    const updated = await UserNotificationModel.markAllRead(req.user!.id);
    res.json({ success: true, updated });
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const ok = await UserNotificationModel.deleteForUser(req.user!.id, String(req.params.id));
    res.status(ok ? 200 : 404).json({ success: ok });
  };

  clearRead = async (req: Request, res: Response): Promise<void> => {
    const removed = await UserNotificationModel.deleteReadForUser(req.user!.id);
    res.json({ success: true, removed });
  };

  /**
   * Email subscriptions for the signed-in user's address. Body: { all: bool } or
   * { stream: 'PLATFORM_UPDATES' | 'PROJECT_INVITES', subscribed: bool }. Billing streams (ACCOUNT, ORG)
   * are always sent and can't be changed.
   */
  updateEmailPreferences = async (req: Request, res: Response): Promise<void> => {
    try {
      const body = req.body || {};
      const email = req.user!.email;
      const subscribed = toBool(body.subscribed);
      if (body.all !== undefined) {
        const on = toBool(body.all);
        if (on === undefined) {
          res.status(400).json({ success: false, message: 'Choose on or off.' });
          return;
        }
        await EmailPreferencesService.setAll(email, on, 'SETTINGS');
      } else {
        const stream = String(body.stream || '') as EmailStream;
        const allowed: EmailStream[] = ['PLATFORM_UPDATES', 'PROJECT_INVITES'];
        const tenantId = stream === 'ORG' ? String(body.tenantId || '') : null;
        if (!allowed.includes(stream) || subscribed === undefined || (stream === 'ORG' && !tenantId)) {
          res.status(400).json({ success: false, message: 'Unknown email setting.' });
          return;
        }
        await EmailPreferencesService.setStream(email, stream, tenantId, subscribed, { userId: req.user!.id, source: 'SETTINGS' });
      }
      res.json({ success: true, emailPrefs: await EmailPreferencesService.status(email) });
    } catch (error) {
      ctrlLogger.error('Error updating email preferences', { error: String(error) });
      res.status(500).json({ success: false, message: 'Could not save your email settings.' });
    }
  };

  getPreferences = async (req: Request, res: Response): Promise<void> => {
    const prefs = await UserNotificationService.getPreferences(req.user!.id);
    res.json({ success: true, preferences: serializePreferences(prefs) });
  };

  updatePreferences = async (req: Request, res: Response): Promise<void> => {
    try {
      const body = req.body || {};
      const typeSettings: Record<string, { inApp?: boolean; push?: boolean }> = {};
      if (body.typeSettings && typeof body.typeSettings === 'object') {
        for (const [type, val] of Object.entries<any>(body.typeSettings)) {
          typeSettings[type] = { inApp: toBool(val?.inApp), push: toBool(val?.push) };
        }
      }
      const prefs = await UserNotificationService.updatePreferences(req.user!.id, {
        notificationsEnabled: toBool(body.notificationsEnabled),
        pushEnabled: toBool(body.pushEnabled),
        quietHoursEnabled: toBool(body.quietHoursEnabled),
        quietHoursStart: body.quietHoursStart,
        quietHoursEnd: body.quietHoursEnd,
        timezone: body.timezone,
        snoozeHours: body.snoozeHours,
        typeSettings,
      });
      res.json({ success: true, preferences: serializePreferences(prefs) });
    } catch (error) {
      ctrlLogger.error('Error saving notification preferences', { error: String(error) });
      res.status(500).json({ success: false, error: 'Could not save your preferences.' });
    }
  };

  pushConfig = async (_req: Request, res: Response): Promise<void> => {
    const config = getWebPushClientConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, enabled: !!config && isPushServerConfigured(), config });
  };

  registerDevice = async (req: Request, res: Response): Promise<void> => {
    try {
      const token = String(req.body?.token || '').trim();
      if (!token || token.length > 4096) {
        res.status(400).json({ success: false, error: 'A valid push token is required.' });
        return;
      }
      const platformRaw = String(req.body?.platform || 'web').toLowerCase() as PushPlatform;
      const platform = VALID_PLATFORMS.includes(platformRaw) ? platformRaw : 'web';
      const device = await PushDeviceTokenModel.upsert({
        userId: req.user!.id,
        tenantId: req.user!.tenantId,
        token,
        platform,
        deviceLabel: req.body?.deviceLabel ? String(req.body.deviceLabel) : null,
        userAgent: req.get('user-agent') || null,
      });
      res.json({ success: true, deviceId: device.id });
    } catch (error) {
      ctrlLogger.error('Error registering push device', { error: String(error) });
      res.status(500).json({ success: false, error: 'Could not register this device.' });
    }
  };

  unregisterDevice = async (req: Request, res: Response): Promise<void> => {
    const userId = req.user!.id;
    let ok = false;
    if (req.body?.token) ok = await PushDeviceTokenModel.deleteByToken(userId, String(req.body.token));
    else if (req.body?.id) ok = await PushDeviceTokenModel.deleteById(userId, String(req.body.id));
    res.json({ success: ok });
  };

  sendTest = async (req: Request, res: Response): Promise<void> => {
    const outcome = await UserNotificationService.notifyUser(req.user!.id, {
      tenantId: req.user!.tenantId,
      type: 'SYSTEM',
      title: 'Test notification',
      body: 'Push notifications are working on this account. You can change what you receive at any time.',
      url: '/notifications',
      entityType: null,
      entityId: null,
    });
    const devices = await PushDeviceTokenModel.findByUser(req.user!.id);
    res.json({
      success: true,
      pushed: outcome.pushed,
      deviceCount: devices.length,
      pushServerReady: isPushServerConfigured(),
    });
  };
}

export default new NotificationController();
