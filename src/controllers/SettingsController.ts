// ══════════════════════════════════════════════════════════════════════
// Settings Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { SettingsService } from '../services/settings.service';
import { EtimsService } from '../services/etims.service';
import ActionLogService from '../services/actionLog.service';
import { POPULAR_CURRENCIES, OTHER_WORLD_CURRENCIES } from '../utils/currencies';
import logger from '../utils/logger';
import { getTenantSharingView } from '../services/tenantGateway.service';

const setLogger = logger.child('SettingsController');

/** Only the workspace admin (tenant owner) may view or change gateway credentials. */
function canManageCredentials(req: Request): boolean {
  return req.user?.role === 'TENANT_OWNER';
}

function denyCredentialAccess(res: Response): void {
  res.status(403).json({ success: false, message: 'Only a workspace admin can manage payment credentials.' });
}

export class SettingsController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuperAdmin = req.user?.role === 'SUPER_ADMIN';
      const tenantId = await SettingsService.resolveTenantId(
        req.tenantId,
        isSuperAdmin
      );
      if (!tenantId) {
        req.flash('error', 'Tenant organization not found.');
        res.redirect('/dashboard');
        return;
      }

      const data = await SettingsService.getSettingsViewData(tenantId, isSuperAdmin, canManageCredentials(req));
      if (!data) {
        req.flash('error', 'Tenant organization not found.');
        res.redirect('/dashboard');
        return;
      }

      const gatewaySharing =
        !isSuperAdmin && data.canManageCredentials ? await getTenantSharingView(tenantId) : null;

      res.set('Cache-Control', 'no-store');
      res.render('pages/settings/index', {
        gatewaySharing,
        title: 'Organization settings',
        tenant: data.tenant,
        canManageCredentials: data.canManageCredentials,
        c2bUrls: data.c2bUrls,
        isC2bActive: data.isC2bActive,
        storageMetrics: data.storageMetrics,
        notificationQuota: data.notificationQuota,
        recentNotificationLogs: data.recentNotificationLogs,
        tenantWhatsappWebhook: data.tenantWhatsappWebhook,
        platformAdminNotifications: data.platformAdminNotifications,
        platformNotificationStatus: data.platformNotificationStatus,
        hasCustomSmtpPass: data.hasCustomSmtpPass,
        hasCustomWhatsappToken: data.hasCustomWhatsappToken,
        hasCustomWhatsappAppSecret: data.hasCustomWhatsappAppSecret,
        savedCustomSmtpPass: data.savedCustomSmtpPass,
        savedCustomWhatsappToken: data.savedCustomWhatsappToken,
        savedCustomWhatsappAppSecret: data.savedCustomWhatsappAppSecret,
        popularCurrencies: POPULAR_CURRENCIES,
        otherWorldCurrencies: OTHER_WORLD_CURRENCIES,
      });
    } catch (error) {
      setLogger.error('Failed to load tenant settings', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuperAdmin = req.user?.role === 'SUPER_ADMIN';
      const tenantId = await SettingsService.resolveTenantId(
        req.tenantId,
        isSuperAdmin
      );
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const result = await SettingsService.updateSettings({
        tenantId,
        body: req.body || {},
        file: req.file,
        isSuperAdmin,
        canManageCredentials: canManageCredentials(req),
      });

      if (!result.success) {
        req.flash('error', result.error || 'Failed to update settings.');
        res.redirect('/settings');
        return;
      }

      if (result.uploadWarning) {
        req.flash('error', result.uploadWarning);
      }

      await ActionLogService.record(req, {
        action: AuditAction.SETTINGS_CHANGE,
        entityType: 'TENANT_SETTINGS',
        entityId: tenantId,
        description: `Updated organization settings and branding assets for "${result.name}"`,
        metadata: result.auditMetadata,
      });

      // Separate, explicit audit entry for gateway credential changes (field names only, never values)
      if (result.credentialChanges && result.credentialChanges.length > 0) {
        await ActionLogService.record(req, {
          action: AuditAction.SETTINGS_CHANGE,
          entityType: 'PAYMENT_CREDENTIALS',
          entityId: tenantId,
          description: `Updated payment credentials: ${result.credentialChanges.join(', ')}`,
          metadata: { changedFields: result.credentialChanges },
        });
      }

      req.flash('success', result.successMessage || 'Organization settings updated successfully.');
      res.redirect('/settings');
    } catch (error) {
      setLogger.error('Failed to update tenant settings', { error: String(error) });
      next(error);
    }
  };

  testPaymentConfig = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      if (req.user?.role === 'SUPER_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Platform payment gateways are configured under Platform Admin → Payment Gateways (/admin/payment-settings).',
        });
        return;
      }
      const results = await SettingsService.testPaymentGatewayConfig(req.body || {});
      res.json(results);
    } catch (err: any) {
      setLogger.error('testPaymentConfig error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not test payment config: ' + err.message });
    }
  };

  registerC2bUrls = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      if (req.user?.role === 'SUPER_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Platform M-Pesa C2B URLs must be registered under Platform Admin → Payment Gateways (/admin/payment-settings).',
        });
        return;
      }
      const tenantId = await SettingsService.resolveTenantId(
        req.tenantId,
        false
      );
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Unauthorized workspace.' });
        return;
      }

      const outcome = await SettingsService.registerC2b(tenantId, req.body || {});
      if (outcome.notFound) {
        res.status(404).json({ success: false, message: 'Tenant not found.' });
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.SETTINGS_CHANGE,
        entityType: 'MPESA_C2B',
        entityId: outcome.tenantId,
        description: outcome.result.success
          ? `Registered M-Pesa C2B URLs for shortcode ${outcome.shortcode} (${outcome.environment})`
          : `Failed M-Pesa C2B URL registration for shortcode ${outcome.shortcode}`,
        metadata: {
          shortcode: outcome.shortcode,
          environment: outcome.environment,
          responseType: outcome.responseType,
          success: outcome.result.success,
        },
      });

      res.status(outcome.result.success ? 200 : 400).json(outcome.result);
    } catch (err: any) {
      setLogger.error('registerC2bUrls error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Failed to register C2B URLs with Safaricom.' });
    }
  };

  activateEtims = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      const tenantId = req.user?.role === 'SUPER_ADMIN' ? null : await SettingsService.resolveTenantId(req.tenantId, false);
      if (!tenantId) {
        res.status(403).json({ success: false, message: 'eTIMS is configured per workspace.' });
        return;
      }
      const body = req.body || {};
      const outcome = await EtimsService.activate(tenantId, {
        environment: body.etimsEnvironment,
        branchId: body.etimsBranchId,
        deviceSerial: body.etimsDeviceSerial,
        itemClassCode: body.etimsItemClassCode,
      });
      await ActionLogService.record(req, {
        action: AuditAction.SETTINGS_CHANGE,
        entityType: 'TAX_EINVOICING',
        entityId: tenantId,
        description: outcome.success ? 'Activated KRA eTIMS e-invoicing' : `KRA eTIMS activation failed: ${outcome.message}`,
      });
      res.status(outcome.success ? 200 : 422).json(outcome);
    } catch (err: any) {
      setLogger.error('activateEtims error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not complete eTIMS activation.' });
    }
  };

  disconnectEtims = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      const tenantId = req.user?.role === 'SUPER_ADMIN' ? null : await SettingsService.resolveTenantId(req.tenantId, false);
      if (!tenantId) {
        res.status(403).json({ success: false, message: 'eTIMS is configured per workspace.' });
        return;
      }
      const outcome = await EtimsService.disconnect(tenantId);
      await ActionLogService.record(req, {
        action: AuditAction.SETTINGS_CHANGE,
        entityType: 'TAX_EINVOICING',
        entityId: tenantId,
        description: 'Disconnected KRA eTIMS e-invoicing',
      });
      res.json(outcome);
    } catch (err: any) {
      setLogger.error('disconnectEtims error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not disconnect eTIMS.' });
    }
  };

  testEmailConfig = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      if (req.user?.role === 'SUPER_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Use the Platform SMTP test control under Platform Email Server (/admin/notifications).',
        });
        return;
      }
      const tenantId = await SettingsService.resolveTenantId(req.tenantId, false);
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Unauthorized workspace.' });
        return;
      }
      const result = await SettingsService.testTenantEmailConfig(tenantId, req.body || {});
      res.status(result.success ? 200 : 400).json(result);
    } catch (err: any) {
      setLogger.error('testEmailConfig error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not test SMTP configuration.' });
    }
  };

  testWhatsappConfig = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      if (req.user?.role === 'SUPER_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Use the Platform WhatsApp API test control (/admin/notifications).',
        });
        return;
      }
      const tenantId = await SettingsService.resolveTenantId(req.tenantId, false);
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Unauthorized workspace.' });
        return;
      }
      const result = await SettingsService.testTenantWhatsappConfig(tenantId, req.body || {});
      res.status(result.success ? 200 : 400).json(result);
    } catch (err: any) {
      setLogger.error('testWhatsappConfig error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not verify WhatsApp API configuration.' });
    }
  };

  rotateWhatsappWebhook = async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'SUPER_ADMIN' && !canManageCredentials(req)) {
      denyCredentialAccess(res);
      return;
    }
    try {
      if (req.user?.role === 'SUPER_ADMIN') {
        res.status(403).json({
          success: false,
          message: 'Rotate the Platform WhatsApp webhook under Platform Email & WhatsApp API (/admin/notifications).',
        });
        return;
      }
      const tenantId = await SettingsService.resolveTenantId(req.tenantId, false);
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Unauthorized workspace.' });
        return;
      }

      const outcome = await SettingsService.rotateTenantWhatsappWebhook(tenantId);
      if (outcome.notFound) {
        res.status(404).json({ success: false, message: 'Tenant not found.' });
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.SETTINGS_CHANGE,
        entityType: 'WHATSAPP_WEBHOOK',
        entityId: outcome.tenantId,
        description: `Regenerated custom WhatsApp webhook callback URL and verify token for "${outcome.tenantName}"`,
      });

      res.set('Cache-Control', 'no-store');
      res.status(200).json({
        success: true,
        callbackUrl: outcome.callbackUrl,
        verifyToken: outcome.verifyToken,
        message: outcome.message,
      });
    } catch (err: any) {
      setLogger.error('rotateWhatsappWebhook error', { error: err?.message });
      res.status(500).json({ success: false, message: 'Could not regenerate WhatsApp webhook credentials.' });
    }
  };
}

export default new SettingsController();
