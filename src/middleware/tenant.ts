// ══════════════════════════════════════════════════════════════════════
// Tenant Isolation Middleware
// Resolves tenant context and enforces strict row-level scoping
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { TenantService } from '../services/tenant.service';
import logger from '../utils/logger';

const tenantLogger = logger.child('Tenant');

/**
 * Resolve tenant context from the authenticated user's session.
 * Attaches tenantId and tenant branding info to the request.
 * SUPER_ADMIN users bypass tenant scoping but have a default tenant context for operational views.
 */
export async function resolveTenant(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user?.role === 'SUPER_ADMIN') {
      res.locals.isSuperAdmin = true;
      const effectiveTenantId = (req.query.tenantId as string) || ((req.session as any)?.activeTenantId as string);
      const ctx = await TenantService.resolveSuperAdminContext(effectiveTenantId);

      if (ctx.tenant) {
        req.tenantId = ctx.tenant.id;
        req.tenant = ctx.tenant;
        res.locals.tenant = ctx.tenant;
      } else {
        req.tenantId = undefined;
        req.tenant = undefined;
        res.locals.tenant = null;
      }

      res.locals.isPayPerDocMode = false;
      res.locals.isSubscriptionExpired = false;
      res.locals.isSubscriptionCancelled = false;
      res.locals.isSubscriptionRestricted = false;
      res.locals.subscriptionExempt = false;
      res.locals.payPerDocEnabled = ctx.platformSettings.payPerDocEnabled;
      res.locals.payPerInvoicePrice = ctx.platformSettings.payPerInvoicePrice;
      res.locals.payPerQuotationPrice = ctx.platformSettings.payPerQuotationPrice;
      (req as any).isPayPerDocMode = false;
      (req as any).isSubscriptionExpired = false;
      (req as any).isSubscriptionCancelled = false;
      (req as any).isSubscriptionRestricted = false;
      (req as any).subscriptionExempt = false;
      (req as any).payPerDocEnabled = ctx.platformSettings.payPerDocEnabled;
      (req as any).payPerInvoicePrice = ctx.platformSettings.payPerInvoicePrice;
      (req as any).payPerQuotationPrice = ctx.platformSettings.payPerQuotationPrice;
      next();
      return;
    }

    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      // Accounts created from a project invitation belong to no organization: they work
      // only inside the projects shared with them. Send project links to that workspace.
      const projectMatch = /^\/projects\/([A-Za-z0-9-]{8,64})(?:[/?#]|$)/.exec(req.originalUrl || '');
      if (req.user) {
        res.redirect(projectMatch ? `/workspace/projects/${projectMatch[1]}` : '/workspace');
        return;
      }
      tenantLogger.warn('No tenant context for unauthenticated request', { path: req.originalUrl });
      res.redirect('/auth/login');
      return;
    }

    const ctx = await TenantService.resolveUserTenantContext(tenantId);
    if (!ctx || !ctx.tenant) {
      tenantLogger.error('Tenant not found', { tenantId });
      req.flash('error', 'Your organization account could not be found.');
      req.session.destroy(() => {
        res.redirect('/auth/login');
      });
      return;
    }

    const {
      tenant,
      subscription,
      platformSettings,
      isExempt,
      isPayPerDocMode,
      isCancelled,
      isSubscriptionExpired,
      isSubscriptionRestricted,
    } = ctx;

    req.tenantId = tenant.id;
    req.tenant = tenant;
    res.locals.tenant = tenant;
    res.locals.isSuperAdmin = false;
    res.locals.subscription = subscription;
    res.locals.isSubscriptionExpired = isSubscriptionExpired;
    res.locals.isSubscriptionCancelled = isCancelled;
    res.locals.isSubscriptionRestricted = isSubscriptionRestricted;
    res.locals.subscriptionExempt = isExempt;
    res.locals.isPayPerDocMode = isPayPerDocMode;
    res.locals.payPerDocEnabled = platformSettings.payPerDocEnabled;
    res.locals.payPerInvoicePrice = platformSettings.payPerInvoicePrice;
    res.locals.payPerQuotationPrice = platformSettings.payPerQuotationPrice;
    (req as any).isSubscriptionExpired = isSubscriptionExpired;
    (req as any).isSubscriptionCancelled = isCancelled;
    (req as any).isSubscriptionRestricted = isSubscriptionRestricted;
    (req as any).subscriptionExempt = isExempt;
    (req as any).isPayPerDocMode = isPayPerDocMode;
    (req as any).payPerDocEnabled = platformSettings.payPerDocEnabled;
    (req as any).payPerInvoicePrice = platformSettings.payPerInvoicePrice;
    (req as any).payPerQuotationPrice = platformSettings.payPerQuotationPrice;

    if (isPayPerDocMode) {
      if (!TenantService.isAllowedInPayPerDocMode(req.originalUrl)) {
        req.flash('info', 'Your workspace is on Pay-Per-Document mode (Invoices & Quotations). Upgrade to a subscription plan to unlock Projects, Maintenance, Accounting, and Team.');
        res.redirect('/subscription');
        return;
      }
      next();
      return;
    }

    if (!isExempt && !isSubscriptionRestricted && !tenant.isActive) {
      tenantLogger.warn('Tenant suspended by administrator', { tenantId });
      req.flash('error', 'Your organization account has been suspended by the platform administrator.');
      req.session.destroy(() => {
        res.redirect('/auth/login');
      });
      return;
    }

    if (!isExempt && isSubscriptionRestricted) {
      if (
        TenantService.isAllowedInReadOnlyMode(
          req.method,
          req.originalUrl,
          platformSettings.payPerDocEnabled !== false
        )
      ) {
        next();
        return;
      }

      const expiredText = subscription?.current_period_end
        ? ` (expired on ${new Date(subscription.current_period_end).toLocaleDateString('en-KE', { dateStyle: 'medium' })})`
        : '';
      const msg = isCancelled
        ? `Your subscription is cancelled${expiredText}. Renew your plan to create or modify records, or create individual invoices and quotations on the fly.`
        : `Your subscription has expired${expiredText}. Your workspace is currently in view-only mode — please renew to create or modify records.`;

      const wantsJson =
        req.xhr ||
        Boolean(req.headers.accept && req.headers.accept.includes('application/json')) ||
        Boolean(req.is && req.is('application/json'));

      if (wantsJson) {
        res.status(402).json({
          success: false,
          subscriptionExpired: true,
          redirectUrl: '/subscription/pay?from=create',
          message: msg,
        });
        return;
      }

      req.flash('warning', msg);
      res.redirect('/subscription/pay?from=create');
      return;
    }

    next();
  } catch (error) {
    tenantLogger.error('Tenant resolution error', { error: String(error) });
    next(error);
  }
}

/**
 * Guard that ensures a valid tenant context exists on the request.
 * Use this on any route that performs tenant-scoped database operations.
 */
export function requireTenantContext(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role === 'SUPER_ADMIN') {
    next();
    return;
  }

  if (!req.tenantId) {
    tenantLogger.error('Missing tenant context on protected route', {
      path: req.path,
      userId: req.user?.id,
    });
    res.status(403).json({ error: 'Tenant context required' });
    return;
  }

  next();
}
