// ══════════════════════════════════════════════════════════════════════
// Super Admin Platform Management Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { AdminService } from '../services/admin.service';
import {
  getPlatformC2bUrls,
  isPlatformC2bConfigured,
  registerPlatformC2bUrls,
} from '../services/platformMpesaC2b.service';
import {
  getPaystackWebhookUrl,
  isPaystackConfigured,
  isPaystackLiveKeys,
} from '../services/paystackBilling.service';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import appConfig from '../config/app';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';

const adminLogger = logger.child('AdminController');

export class AdminController {
  listTenants = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = extractPaginationParams(req, 10);
      const { tenants, total, plans } = await AdminService.listTenants({
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(total, params, req);

      res.render('pages/admin/tenants', {
        title: 'Organizations',
        tenants,
        plans,
        pagination,
        filters: params,
        formatKES,
      });
    } catch (error) {
      adminLogger.error('Failed to list tenants', { error: String(error) });
      next(error);
    }
  };

  showNewTenant = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const plans = await AdminService.getActivePlansRaw();
      res.render('pages/admin/new-tenant', {
        title: 'Add organization',
        plans,
      });
    } catch (error) {
      next(error);
    }
  };

  handleCreateTenant = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.createTenant(req.body || {}, req.user?.id);
      if (!result.success) {
        req.flash('error', result.error || 'Failed to create organization.');
        res.redirect('/admin/tenants/new');
        return;
      }

      req.flash('success', `Organization "${result.companyName}" created successfully.`);
      res.redirect('/admin/tenants');
    } catch (error) {
      adminLogger.error('Failed to create tenant', { error: String(error) });
      next(error);
    }
  };

  listPlans = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const [plans, paymentSettings] = await Promise.all([
        AdminService.listPlansWithActiveCounts(),
        AdminService.getPaymentSettings(),
      ]);
      res.render('pages/admin/plans', {
        title: 'Subscription plans',
        plans,
        exchangeRate: paymentSettings.paypalExchangeRate || 130,
        formatKES,
      });
    } catch (error) {
      next(error);
    }
  };

  createPlan = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.createPlan(req.body || {}, req.user?.id);
      if (!result.success) {
        req.flash('error', result.error || 'Failed to create plan.');
        res.redirect('/admin/plans');
        return;
      }

      req.flash('success', `Subscription plan "${result.name}" created successfully.`);
      res.redirect('/admin/plans');
    } catch (error) {
      adminLogger.error('Failed to create subscription plan', { error: String(error) });
      req.flash('error', 'Failed to create plan: ' + (error instanceof Error ? error.message : String(error)));
      res.redirect('/admin/plans');
    }
  };

  updatePlan = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.updatePlan(String(req.params.id), req.body || {}, req.user?.id);
      if (!result.success) {
        req.flash('error', result.error || 'Failed to update plan.');
        res.redirect('/admin/plans');
        return;
      }

      req.flash('success', `Subscription plan "${result.name}" updated successfully.`);
      res.redirect('/admin/plans');
    } catch (error) {
      adminLogger.error('Failed to update plan', { error: String(error) });
      req.flash('error', 'Failed to update plan: ' + (error instanceof Error ? error.message : String(error)));
      res.redirect('/admin/plans');
    }
  };

  togglePlanStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await AdminService.togglePlanStatus(String(req.params.id));
      req.flash('success', 'Plan status updated.');
      res.redirect('/admin/plans');
    } catch (error) {
      next(error);
    }
  };

  suspendTenant = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.suspendTenant(String(req.params.id), req.user?.id);
      if (!result.success) {
        req.flash('error', result.error || 'Organization not found.');
        res.redirect('/admin/tenants');
        return;
      }

      req.flash('success', `Organization "${result.tenantName}" has been suspended.`);
      res.redirect('/admin/tenants');
    } catch (error) {
      adminLogger.error('Failed to suspend tenant', { error: String(error) });
      next(error);
    }
  };

  activateTenant = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.activateTenant(String(req.params.id), req.user?.id);
      if (!result.success) {
        req.flash('error', result.error || 'Organization not found.');
        res.redirect('/admin/tenants');
        return;
      }

      req.flash('success', `Organization "${result.tenantName}" has been activated.`);
      res.redirect('/admin/tenants');
    } catch (error) {
      adminLogger.error('Failed to activate tenant', { error: String(error) });
      next(error);
    }
  };

  toggleTenantWhitelist = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.toggleTenantWhitelist(String(req.params.id), req.user?.id);
      if (!result.success) {
        req.flash('error', result.error || 'Organization not found.');
        res.redirect('/admin/tenants');
        return;
      }

      req.flash(
        'success',
        result.newExemptStatus
          ? `Organization "${result.tenantName}" is now WHITELISTED from paying subscription fees.`
          : `Subscription fee whitelist removed for organization "${result.tenantName}". Account will be billed normally.`
      );
      res.redirect('/admin/tenants');
    } catch (error) {
      adminLogger.error('Failed to toggle tenant whitelist', { error: String(error) });
      next(error);
    }
  };

  updateTenantSubscription = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AdminService.updateTenantSubscription(String(req.params.id), req.body || {});
      if (!result.success) {
        req.flash('error', result.error || 'Plan selection is required.');
        res.redirect('/admin/tenants');
        return;
      }

      req.flash('success', 'Organization subscription package updated and activated.');
      res.redirect('/admin/tenants');
    } catch (error) {
      adminLogger.error('Failed to update tenant subscription', { error: String(error) });
      next(error);
    }
  };

  scanSubscriptions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { remindersResult, expirationResult } = await AdminService.runSubscriptionScan();
      req.flash(
        'success',
        `Subscription Scan Complete: Sent ${remindersResult.remindersSent} daily 3-day reminder(s). Scanned ${expirationResult.totalScanned} account(s), auto-renewed ${expirationResult.autoRenewed} via saved card, expired ${expirationResult.totalDeactivated}, issued ${expirationResult.invoicesGenerated} renewal invoice(s).`
      );
      res.redirect('/admin/tenants');
    } catch (error) {
      adminLogger.error('Failed to scan subscriptions', { error: String(error) });
      next(error);
    }
  };

  getPaymentSettings = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      let settings = await AdminService.getPaymentSettings();
      if (!settings.mpesaC2bWebhookToken) {
        const freshToken = crypto.randomBytes(24).toString('hex');
        settings = await PlatformPaymentSettingsModel.updateSettings({
          mpesaC2bWebhookToken: freshToken,
        });
      }
      const platformC2bUrls = getPlatformC2bUrls(settings.mpesaC2bWebhookToken, appConfig.appUrl);
      const isPlatformC2bActive = isPlatformC2bConfigured(settings);
      const paystackWebhookUrl = getPaystackWebhookUrl(appConfig.appUrl);
      const isPaystackActive = isPaystackConfigured(settings);
      const isPaystackLive = isPaystackLiveKeys(settings);

      res.render('pages/admin/payment-settings', {
        title: 'Platform payment gateways',
        settings,
        platformC2bUrls,
        isPlatformC2bActive,
        paystackWebhookUrl,
        isPaystackActive,
        isPaystackLive,
      });
    } catch (error) {
      adminLogger.error('Failed to load platform payment settings', { error: String(error) });
      next(error);
    }
  };

  registerPlatformC2b = async (req: Request, res: Response): Promise<void> => {
    try {
      let settings = await AdminService.getPaymentSettings();
      const body = req.body || {};

      let webhookToken = settings.mpesaC2bWebhookToken;
      if (!webhookToken) {
        webhookToken = crypto.randomBytes(24).toString('hex');
      }

      const rawC2bEnv = String(body.mpesaC2bEnvironment || '').trim().toLowerCase();
      const c2bEnvOverride: '' | 'sandbox' | 'production' =
        rawC2bEnv === 'sandbox' || rawC2bEnv === 'production' ? rawC2bEnv : '';
      const rawC2bType = String(body.mpesaC2bShortcodeType || '').trim().toUpperCase();
      const c2bTypeOverride: '' | 'PAYBILL' | 'TILL' =
        rawC2bType === 'PAYBILL' || rawC2bType === 'TILL' ? rawC2bType : '';
      const stkEnv: 'sandbox' | 'production' =
        body.mpesaEnvironment === 'sandbox' ? 'sandbox' : 'production';
      const environment: 'sandbox' | 'production' = c2bEnvOverride || stkEnv;
      const responseType: 'Completed' | 'Cancelled' =
        body.mpesaC2bResponseType === 'Cancelled' ? 'Cancelled' : 'Completed';
      const shortcode = String(
        body.mpesaC2bShortcode || body.mpesaShortcode || settings.mpesaC2bShortcode || settings.mpesaShortcode || ''
      ).trim();
      const consumerKey = String(
        body.mpesaC2bConsumerKey || body.mpesaConsumerKey || settings.mpesaC2bConsumerKey || settings.mpesaConsumerKey || ''
      ).trim();
      const consumerSecret = String(
        body.mpesaC2bConsumerSecret || body.mpesaConsumerSecret || settings.mpesaC2bConsumerSecret || settings.mpesaConsumerSecret || ''
      ).trim();

      // Persist latest credentials & C2B config before calling Safaricom
      await PlatformPaymentSettingsModel.updateSettings({
        mpesaEnvironment: stkEnv,
        mpesaShortcode: body.mpesaShortcode ? String(body.mpesaShortcode).trim() : settings.mpesaShortcode,
        mpesaConsumerKey: body.mpesaConsumerKey ? String(body.mpesaConsumerKey).trim() : settings.mpesaConsumerKey,
        mpesaConsumerSecret: body.mpesaConsumerSecret ? String(body.mpesaConsumerSecret).trim() : settings.mpesaConsumerSecret,
        mpesaC2bEnabled: true,
        mpesaC2bEnvironment: c2bEnvOverride,
        mpesaC2bShortcodeType: c2bTypeOverride,
        mpesaC2bShortcode: typeof body.mpesaC2bShortcode === 'string' ? body.mpesaC2bShortcode.trim() : settings.mpesaC2bShortcode,
        mpesaC2bConsumerKey: typeof body.mpesaC2bConsumerKey === 'string' ? body.mpesaC2bConsumerKey.trim() : settings.mpesaC2bConsumerKey,
        mpesaC2bConsumerSecret:
          typeof body.mpesaC2bConsumerSecret === 'string' && body.mpesaC2bConsumerSecret.trim()
            ? body.mpesaC2bConsumerSecret.trim()
            : settings.mpesaC2bConsumerSecret,
        mpesaC2bResponseType: responseType,
        mpesaC2bWebhookToken: webhookToken,
      });

      const result = await registerPlatformC2bUrls({
        shortcode,
        consumerKey,
        consumerSecret,
        environment,
        responseType,
        webhookToken,
        baseUrl: appConfig.appUrl,
      });

      res.status(result.success ? 200 : 400).json(result);
    } catch (error: any) {
      adminLogger.error('Failed to register platform C2B URLs', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to register Platform C2B URLs with Safaricom.' });
    }
  };

  updatePaymentSettings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await AdminService.updatePaymentSettings(req.body || {});
      if (outcome.warning) {
        req.flash('warning', outcome.warning);
        res.redirect('/admin/payment-settings');
        return;
      }

      req.flash('success', 'Platform payment gateways and subscription payment methods updated successfully.');
      res.redirect('/admin/payment-settings');
    } catch (error) {
      adminLogger.error('Failed to update platform payment settings', { error: String(error) });
      next(error);
    }
  };

  getNotificationSettings = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await AdminService.getNotificationSettingsViewData();
      res.set('Cache-Control', 'no-store');
      res.render('pages/admin/notifications', {
        title: 'Platform email & WhatsApp API',
        ...data,
      });
    } catch (error) {
      adminLogger.error('Failed to load platform notification settings', { error: String(error) });
      next(error);
    }
  };

  updateNotificationSettings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await AdminService.updateNotificationSettings(req.body || {});
      req.flash('success', 'Email (SMTP) and WhatsApp settings saved.');
      const redirectTo = req.body?.returnTo === '/settings' ? '/settings' : '/admin/notifications';
      res.redirect(redirectTo);
    } catch (error) {
      adminLogger.error('Failed to update platform notification settings', { error: String(error) });
      next(error);
    }
  };

  testPlatformEmail = async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await AdminService.testPlatformSmtp(req.body || {});
      res.status(result.success ? 200 : 400).json(result);
    } catch (error: any) {
      res.status(500).json({ success: false, message: error?.message || 'SMTP test failed.' });
    }
  };

  testPlatformWhatsapp = async (req: Request, res: Response): Promise<void> => {
    try {
      const result = await AdminService.testPlatformWhatsapp(req.body || {});
      res.status(result.success ? 200 : 400).json(result);
    } catch (error: any) {
      res.status(500).json({ success: false, message: error?.message || 'WhatsApp API test failed.' });
    }
  };

  rotatePlatformWhatsappWebhook = async (_req: Request, res: Response): Promise<void> => {
    try {
      const result = await AdminService.rotatePlatformWhatsappWebhook();
      res.set('Cache-Control', 'no-store');
      res.status(200).json(result);
    } catch (error: any) {
      adminLogger.error('Failed to rotate platform WhatsApp webhook credentials', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to regenerate WhatsApp webhook credentials.' });
    }
  };
}

export default new AdminController();
