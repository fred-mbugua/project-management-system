// ══════════════════════════════════════════════════════════════════════
// Tenant SMS Settings Controller (Thin HTTP Layer)
// Workspace admins choose between their own SMS gateway and paid platform
// SMS (with explicit consent to the current price).
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { SmsModel } from '../models/sms.model';
import { getCurrentUsageMonth } from '../models/notification.model';
import { SmsService, savedSecretKeys } from '../services/sms.service';
import { SMS_PROVIDERS, SMS_PROVIDER_KEYS } from '../services/sms/providers';
import { maskPhone } from '../services/sms/smsText';
import ActionLogService from '../services/actionLog.service';
import logger from '../utils/logger';

const smsCtlLogger = logger.child('SmsSettingsController');

/** Gateway credentials and billing consent are workspace-admin decisions. */
function isWorkspaceAdmin(req: Request): boolean {
  return req.user?.role === 'TENANT_OWNER';
}

export class SmsSettingsController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        req.flash('error', 'SMS settings are configured per organization.');
        res.redirect(req.user?.role === 'SUPER_ADMIN' ? '/admin/sms' : '/dashboard');
        return;
      }
      const usageMonth = getCurrentUsageMonth();
      const [settings, status, platform, monthStats, recent] = await Promise.all([
        SmsModel.getTenantSettings(tenantId),
        SmsService.getTenantSmsStatus(tenantId),
        SmsModel.getPlatformSettings(),
        SmsModel.getTenantMonthStats(tenantId, usageMonth).catch(() => ({ sent: 0, failed: 0, queued: 0, cost: 0, segments: 0 })),
        SmsModel.listRecentForTenant(tenantId, 25).catch(() => []),
      ]);

      res.set('Cache-Control', 'no-store');
      res.render('pages/settings/sms', {
        title: 'SMS messaging',
        settings,
        status,
        platform,
        monthStats,
        usageMonth,
        recent: recent.map((m) => ({ ...m, recipient: maskPhone(m.recipient) })),
        providers: SMS_PROVIDER_KEYS.map((k) => SMS_PROVIDERS[k]),
        savedSecrets: savedSecretKeys(settings.secretsEnc),
        canManage: isWorkspaceAdmin(req),
      });
    } catch (error) {
      smsCtlLogger.error('Failed to load SMS settings', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response): Promise<void> => {
    if (!req.tenantId || !req.user) {
      res.redirect('/dashboard');
      return;
    }
    if (!isWorkspaceAdmin(req)) {
      req.flash('error', 'Only the workspace admin can change SMS settings.');
      res.redirect('/settings/sms');
      return;
    }
    try {
      const result = await SmsService.saveTenantSettings({ tenantId: req.tenantId, userId: req.user.id, body: req.body || {} });
      if (result.ok) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'TENANT_SMS_SETTINGS',
          entityId: req.tenantId,
          description: `Updated SMS settings (mode: ${req.body?.providerMode === 'PLATFORM' ? 'platform SMS' : 'own gateway'})`,
          metadata: {
            smsEnabled: req.body?.smsEnabled === '1',
            providerMode: req.body?.providerMode,
            provider: req.body?.provider,
            platformConsent: req.body?.platformConsent === '1',
          },
        });
      }
      req.flash(result.ok ? 'success' : 'error', result.message);
    } catch (error: any) {
      smsCtlLogger.error('Failed to save SMS settings', { error: error?.message });
      req.flash('error', 'Could not save SMS settings.');
    }
    res.redirect('/settings/sms');
  };

  test = async (req: Request, res: Response): Promise<void> => {
    if (!req.tenantId || !req.user) {
      res.status(400).json({ success: false, message: 'No organization selected.' });
      return;
    }
    if (!isWorkspaceAdmin(req)) {
      res.status(403).json({ success: false, message: 'Only the workspace admin can test SMS settings.' });
      return;
    }
    try {
      const result = await SmsService.testTenantConnection({ tenantId: req.tenantId, userId: req.user.id, body: req.body || {} });
      res.set('Cache-Control', 'no-store');
      res.status(result.success ? 200 : 400).json(result);
    } catch (error: any) {
      smsCtlLogger.error('SMS test failed', { error: error?.message });
      res.status(500).json({ success: false, message: 'SMS test failed unexpectedly.' });
    }
  };
}

export default new SmsSettingsController();
