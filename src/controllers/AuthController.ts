// ══════════════════════════════════════════════════════════════════════
// Authentication Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction } from '../models/types';
import { MarketingService } from '../services/marketing.service';
import { AuthService } from '../services/auth.service';
import ActionLogService from '../services/actionLog.service';
import logger from '../utils/logger';
import { resetRateLimit } from '../middleware/rateLimit';

const authLogger = logger.child('AuthController');

/**
 * Issue a fresh session id when a visitor becomes authenticated (prevents session fixation).
 * Keeps the post-login redirect target across the regeneration.
 */
function regenerateSession(req: Request): Promise<void> {
  const returnTo = req.session?.returnTo;
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) {
        reject(err);
        return;
      }
      if (returnTo) req.session.returnTo = returnTo;
      resolve();
    });
  });
}

export class AuthController {
  showLogin = async (_req: Request, res: Response): Promise<void> => {
    const viewData = await AuthService.getLoginViewData();
    res.render('pages/auth/login', {
      title: 'Sign in',
      layout: 'layouts/auth',
      metaDescription: 'Sign in to your PM & ERP SaaS workspace to manage invoices, quotations, payments and projects.',
      canonicalUrl: `${MarketingService.getBaseUrl()}/auth/login`,
      ...viewData,
    });
  };

  handleLogin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AuthService.authenticateLocalUser(req.body);
      if (!result.success || !result.user) {
        req.flash('error', result.error || 'Invalid email or password.');
        res.redirect('/auth/login');
        return;
      }

      const { user, isSubscriptionExpired } = result;
      await resetRateLimit('login-account', String(req.body?.email || '').trim().toLowerCase());
      await regenerateSession(req);
      req.session.userId = user.id;
      req.session.tenantId = user.tenantId ?? null;
      req.session.role = user.role;

      authLogger.info('User logged in', {
        userId: user.id,
        role: user.role,
      });

      await ActionLogService.record(req, {
        action: AuditAction.LOGIN,
        entityType: 'USER',
        entityId: user.id,
        description: `User ${user.email} signed into workspace`,
        metadata: { role: user.role, email: user.email },
      });

      const returnTo = req.session.returnTo || '/dashboard';
      delete req.session.returnTo;

      if (isSubscriptionExpired) {
        req.flash(
          'warning',
          'Your subscription has expired. You are currently in view-only mode (you can still create pay-per-document invoices & quotations). Renew anytime to restore full access.'
        );
        res.redirect(returnTo);
        return;
      }

      req.flash('success', `Welcome back, ${user.firstName}!`);
      res.redirect(returnTo);
    } catch (error) {
      authLogger.error('Login error', { error: String(error) });
      next(error);
    }
  };

  showRegister = async (req: Request, res: Response): Promise<void> => {
    try {
      const viewData = await AuthService.getRegisterViewData((req.query.plan as string) || '');
      res.render('pages/auth/register', {
        title: 'Create account',
        layout: 'layouts/auth',
        metaDescription: 'Create your workspace: start a 30-day trial or pay per invoice and quotation. Invoices, M-Pesa payments, Gantt projects and calendar sync.',
        canonicalUrl: `${MarketingService.getBaseUrl()}/auth/register`,
        ...viewData,
      });
    } catch (error) {
      authLogger.error('Failed to load plans for registration', { error: String(error) });
      res.render('pages/auth/register', {
        title: 'Create account',
        layout: 'layouts/auth',
        metaDescription: 'Create your workspace: start a 30-day trial or pay per invoice and quotation. Invoices, M-Pesa payments, Gantt projects and calendar sync.',
        canonicalUrl: `${MarketingService.getBaseUrl()}/auth/register`,
        plans: [],
        requestedPlan: '',
        googleConfigured: false,
        payPerDocEnabled: true,
        payPerInvoicePrice: 10,
        payPerQuotationPrice: 10,
        payPerInvoicePriceUsd: 0.1,
        payPerQuotationPriceUsd: 0.1,
        exchangeRate: 130,
      });
    }
  };

  handleRegister = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await AuthService.registerWorkspace(req.body, req.ip || 'unknown');
      if (!result.success || !result.user || !result.tenant) {
        req.flash('error', result.error || 'Registration failed.');
        res.redirect('/auth/register');
        return;
      }

      authLogger.info('New tenant registered', {
        tenantId: result.tenant.id,
        userId: result.user.id,
        companyName: result.tenant.name,
        planName: result.planName,
      });

      await regenerateSession(req);
      req.session.userId = result.user.id;
      req.session.tenantId = result.tenant.id;
      req.session.role = result.user.role;

      if (result.isPayPerDocSignup) {
        const docPriceLabel =
          res.locals.pricingCurrency === 'USD'
            ? `$${Number(result.payPerInvoicePriceUsd ?? 0.1).toFixed(2)}`
            : `KES ${result.payPerInvoicePrice}`;
        req.flash(
          'success',
          `Welcome! Your Pay-Per-Document billing workspace "${result.tenant.name}" is ready. Generate invoices or quotations anytime and pay ${docPriceLabel} per document to unlock PDF download.`
        );
        res.redirect('/invoices/new');
        return;
      }

      req.flash(
        'success',
        `Welcome! Your workspace "${result.tenant.name}" is ready on the ${result.planName} plan with a 30-day free trial.`
      );
      res.redirect('/dashboard');
    } catch (error) {
      authLogger.error('Registration error', { error: String(error) });
      next(error);
    }
  };

  startGoogleAuth = async (req: Request, res: Response): Promise<void> => {
    try {
      const prep = await AuthService.prepareGoogleAuthRedirect(String(req.query.mode || ''));
      if (!prep.configured || !prep.authUrl || !prep.oauthSession) {
        req.flash(
          'warning',
          'Google sign-in is not configured yet. Please sign in with your email and password or contact the platform administrator.'
        );
        res.redirect('/auth/login');
        return;
      }

      (req.session as any).googleOAuth = prep.oauthSession;
      req.session.save(() => {
        res.redirect(prep.authUrl!);
      });
    } catch (error) {
      authLogger.error('Google OAuth start error', { error: String(error) });
      req.flash('error', 'Could not start Google sign-in. Please try again.');
      res.redirect('/auth/login');
    }
  };

  handleGoogleCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const oauthSession = (req.session as any).googleOAuth;
      delete (req.session as any).googleOAuth;

      const result = await AuthService.completeGoogleCallback({
        oauthSession,
        returnedState: typeof req.query.state === 'string' ? req.query.state : '',
        code: typeof req.query.code === 'string' ? req.query.code : '',
        oauthError: typeof req.query.error === 'string' ? req.query.error : '',
        ipAddress: req.ip || 'unknown',
      });

      if (!result.success || !result.user) {
        req.flash(result.flashType || 'error', result.error || 'Google sign-in failed.');
        res.redirect('/auth/login');
        return;
      }

      if (!result.isNewWorkspace) {
        await regenerateSession(req);
        req.session.userId = result.user.id;
        req.session.tenantId = result.user.tenantId ?? null;
        req.session.role = result.user.role;

        await ActionLogService.record(req, {
          action: AuditAction.LOGIN,
          entityType: 'USER',
          entityId: result.user.id,
          description: `User ${result.user.email} signed in via Google`,
          metadata: { provider: 'GOOGLE', role: result.user.role },
        });

        const returnTo = req.session.returnTo || '/dashboard';
        delete req.session.returnTo;
        req.flash('success', `Welcome back, ${result.user.firstName}!`);
        res.redirect(returnTo);
        return;
      }

      await regenerateSession(req);
      req.session.userId = result.user.id;
      req.session.tenantId = result.tenant.id;
      req.session.role = result.user.role;

      // Signed up from a project invitation: finish accepting it before anything else.
      const pendingInvite = req.session.returnTo;
      if (typeof pendingInvite === 'string' && pendingInvite.startsWith('/invite/')) {
        delete req.session.returnTo;
        req.flash('success', `Welcome, ${result.firstName}! Review and accept your project invitation below.`);
        res.redirect(pendingInvite);
        return;
      }

      if (result.isPayPerDoc) {
        const docPriceLabel =
          res.locals.pricingCurrency === 'USD'
            ? `$${Number(result.payPerInvoicePriceUsd ?? 0.1).toFixed(2)}`
            : `KES ${result.payPerInvoicePrice}`;
        req.flash(
          'success',
          `Welcome, ${result.firstName}! Your Pay-Per-Document account is ready — create an invoice or quotation right away and pay ${docPriceLabel} per document to download.`
        );
        res.redirect('/invoices/new');
        return;
      }

      req.flash('success', `Welcome, ${result.firstName}! Your workspace is ready with a 30-day free trial.`);
      res.redirect('/dashboard');
    } catch (error) {
      authLogger.error('Google OAuth callback error', { error: String(error) });
      next(error);
    }
  };

  handleLogout = async (req: Request, res: Response): Promise<void> => {
    const userId = req.session?.userId;

    if (userId) {
      await ActionLogService.record(req, {
        action: AuditAction.LOGOUT,
        entityType: 'USER',
        entityId: userId,
        description: 'User signed out of workspace',
      });
    }

    req.session.destroy((err) => {
      if (err) {
        authLogger.error('Session destruction error', { error: String(err) });
      }

      res.clearCookie('pmerp.sid');
      authLogger.info('User logged out', { userId });
      res.redirect('/auth/login');
    });
  };
}

export default new AuthController();
