// ══════════════════════════════════════════════════════════════════════
// Authentication Controller
// Handles login, registration (tenant onboarding), and logout
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import axios from 'axios';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, withTransaction } from '../config/database';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import {
  UserModel,
  TenantModel,
  SubscriptionModel,
  AuditLogModel,
  UserRole,
  SubscriptionTier,
  SubscriptionStatus,
  AuditAction,
} from '../models';
import ActionLogService from '../services/actionLog.service';
import logger from '../utils/logger';

const authLogger = logger.child('AuthController');

// ──────────────────────────────────────────────
// Validation Schemas
// ──────────────────────────────────────────────

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const registerSchema = z.object({
  companyName: z.string().min(2, 'Company name must be at least 2 characters'),
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  confirmPassword: z.string().min(1, 'Please confirm your password'),
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  phone: z.string().optional(),
  planId: z.string().optional(),
  billingCycle: z.enum(['monthly', 'annual']).optional().default('monthly'),
}).refine((data) => data.password === data.confirmPassword, {
  message: 'Passwords do not match',
  path: ['confirmPassword'],
});

export class AuthController {
  /**
   * Render login page
   */
  showLogin = async (_req: Request, res: Response): Promise<void> => {
    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    const googleConfigured = Boolean(
      platformSettings.googleOauthEnabled &&
      platformSettings.googleClientId &&
      platformSettings.googleClientSecret
    );
    res.render('pages/auth/login', {
      title: 'Sign In',
      layout: 'layouts/auth',
      googleConfigured,
      payPerDocEnabled: platformSettings.payPerDocEnabled,
      payPerInvoicePrice: platformSettings.payPerInvoicePrice,
    });
  };

  /**
   * Process login form
   */
  handleLogin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const validation = loginSchema.safeParse(req.body);

      if (!validation.success) {
        const errors = validation.error.issues.map((e: any) => e.message);
        req.flash('error', errors.join('. '));
        res.redirect('/auth/login');
        return;
      }

      const { email, password } = validation.data;

      // Find user by email using raw SQL UserModel
      const user = await UserModel.findByEmail(email);

      if (!user || !user.isActive) {
        req.flash('error', 'Invalid email or password.');
        res.redirect('/auth/login');
        return;
      }

      // Verify password
      const isValidPassword = await bcrypt.compare(password, user.passwordHash);
      if (!isValidPassword) {
        req.flash('error', 'Invalid email or password.');
        res.redirect('/auth/login');
        return;
      }

      // Check subscription status for non-super-admin users
      let isSubscriptionExpired = false;
      if (user.role !== UserRole.SUPER_ADMIN && user.tenantId) {
        const subRes = await query(
          `SELECT status, current_period_end FROM tenant_subscriptions WHERE tenant_id = $1 LIMIT 1`,
          [user.tenantId]
        );
        if (subRes.rows.length > 0) {
          const sub = subRes.rows[0];
          if (sub.status === 'EXPIRED' || (sub.current_period_end && new Date(sub.current_period_end) < new Date())) {
            isSubscriptionExpired = true;
          }
        }
      }

      // Check tenant is active (if deactivated not due to expired subscription, block)
      if (user.role !== UserRole.SUPER_ADMIN && user.tenant && !user.tenant.isActive && !isSubscriptionExpired) {
        req.flash('error', 'Your organization account has been suspended by the platform administrator. Please contact support.');
        res.redirect('/auth/login');
        return;
      }

      // Update last login
      await UserModel.updateLastLogin(user.id);

      // Create session
      req.session.userId = user.id;
      req.session.tenantId = user.tenantId ?? null;
      req.session.role = user.role;

      authLogger.info('User logged in', {
        userId: user.id,
        email: user.email,
        role: user.role,
      });

      // Action Log
      await ActionLogService.record(req, {
        action: AuditAction.LOGIN,
        entityType: 'USER',
        entityId: user.id,
        description: `User ${user.email} signed into workspace`,
        metadata: { role: user.role, email: user.email },
      });

      // If subscription is expired, direct immediately to the subscription payment page
      if (isSubscriptionExpired) {
        req.flash('warning', 'Your organization subscription has expired. Please settle your renewal invoice to restore full access.');
        res.redirect('/subscription/pay');
        return;
      }

      // Redirect to intended page or dashboard
      const returnTo = req.session.returnTo || '/dashboard';
      delete req.session.returnTo;

      req.flash('success', `Welcome back, ${user.firstName}!`);
      res.redirect(returnTo);
    } catch (error) {
      authLogger.error('Login error', { error: String(error) });
      next(error);
    }
  };

  /**
   * Render registration page (Tenant Onboarding)
   */
  showRegister = async (req: Request, res: Response): Promise<void> => {
    try {
      const [plansRes, platformSettings] = await Promise.all([
        query(`SELECT * FROM subscription_plans WHERE is_active = TRUE ORDER BY monthly_price ASC`),
        PlatformPaymentSettingsModel.getSettings(),
      ]);
      const plans = plansRes.rows.map((p: any) => ({
        id: p.id,
        name: p.name,
        tier: p.tier,
        monthlyPrice: parseFloat(p.monthly_price || 0),
        annualPrice: parseFloat(p.annual_price || 0),
        price: parseFloat(p.price || p.monthly_price || 0),
        description: p.description,
        maxUsers: p.max_users,
        maxProjects: p.max_projects,
        maxStorageMb: p.max_storage_mb,
        features: typeof p.features === 'string' ? JSON.parse(p.features) : (p.features || {}),
      }));

      const requestedPlan = (req.query.plan as string || '').trim().toLowerCase();
      const googleConfigured = Boolean(
        platformSettings.googleOauthEnabled &&
        platformSettings.googleClientId &&
        platformSettings.googleClientSecret
      );

      res.render('pages/auth/register', {
        title: 'Create Account',
        layout: 'layouts/auth',
        plans,
        requestedPlan,
        googleConfigured,
        payPerDocEnabled: platformSettings.payPerDocEnabled,
        payPerInvoicePrice: platformSettings.payPerInvoicePrice,
        payPerQuotationPrice: platformSettings.payPerQuotationPrice,
      });
    } catch (error) {
      authLogger.error('Failed to load plans for registration', { error: String(error) });
      res.render('pages/auth/register', {
        title: 'Create Account',
        layout: 'layouts/auth',
        plans: [],
        requestedPlan: '',
        googleConfigured: false,
        payPerDocEnabled: true,
        payPerInvoicePrice: 10,
        payPerQuotationPrice: 10,
      });
    }
  };

  /**
   * Process registration form - Creates tenant + owner user via raw SQL transaction
   */
  handleRegister = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const validation = registerSchema.safeParse(req.body);

      if (!validation.success) {
        const errors = validation.error.issues.map((e: any) => e.message);
        req.flash('error', errors.join('. '));
        res.redirect('/auth/register');
        return;
      }

      const { companyName, email, password, firstName, lastName, phone, planId, billingCycle } = validation.data;

      // Check if email already exists
      const existingUser = await UserModel.findByEmail(email);

      if (existingUser) {
        req.flash('error', 'An account with this email already exists.');
        res.redirect('/auth/register');
        return;
      }

      // Generate slug from company name
      const slug = companyName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

      // Check slug uniqueness
      const existingTenant = await TenantModel.findBySlug(slug);
      const finalSlug = existingTenant
        ? `${slug}-${Date.now().toString(36)}`
        : slug;

      // Hash password
      const passwordHash = await bcrypt.hash(password, 12);

      const platformSettings = await PlatformPaymentSettingsModel.getSettings();
      const isPayPerDocSignup = planId === 'pay_per_doc' && platformSettings.payPerDocEnabled;

      // Create tenant and owner in an atomic PostgreSQL transaction
      const result = await withTransaction(async (client) => {
        // 1. Create tenant
        const tenant = await TenantModel.create(
          {
            name: companyName,
            slug: finalSlug,
            email: email.toLowerCase(),
            phone: phone || null,
            billingMode: isPayPerDocSignup ? 'PAY_PER_DOC' : 'SUBSCRIPTION',
          },
          client
        );

        // 2. Create owner user
        const user = await UserModel.create(
          {
            tenantId: tenant.id,
            email: email.toLowerCase(),
            passwordHash,
            firstName,
            lastName,
            phone: phone || null,
            role: UserRole.TENANT_OWNER,
            authProvider: 'LOCAL',
          },
          client
        );

        // 3. Resolve subscription plan (skip trial subscription if Pay-Per-Document mode selected)
        let chosenPlanName = 'Pay-Per-Document';
        if (!isPayPerDocSignup) {
          let chosenPlan = null;
          if (planId) {
            chosenPlan = await SubscriptionModel.findPlanById(planId, client);
          }
          if (!chosenPlan) {
            chosenPlan = await SubscriptionModel.findPlanByTier(
              SubscriptionTier.STARTER,
              client
            );
          }

          if (chosenPlan) {
            chosenPlanName = chosenPlan.name;
            await SubscriptionModel.createTenantSubscription(
              {
                tenantId: tenant.id,
                planId: chosenPlan.id,
                status: SubscriptionStatus.TRIAL,
                billingCycle: billingCycle || 'monthly',
                currentPeriodStart: new Date(),
                currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                autoRenew: true,
              },
              client
            );
          }
        }

        // 4. Create audit log
        await AuditLogModel.create(
          {
            tenantId: tenant.id,
            userId: user.id,
            action: AuditAction.CREATE,
            entityType: 'Tenant',
            entityId: tenant.id,
            description: `New tenant "${companyName}" registered on ${chosenPlanName} by ${firstName} ${lastName}`,
            ipAddress: req.ip || 'unknown',
          },
          client
        );

        return { tenant, user, planName: chosenPlanName, isPayPerDocSignup };
      });

      authLogger.info('New tenant registered', {
        tenantId: result.tenant.id,
        userId: result.user.id,
        companyName,
        planName: result.planName,
      });

      // Auto-login after registration
      req.session.userId = result.user.id;
      req.session.tenantId = result.tenant.id;
      req.session.role = result.user.role;

      if (result.isPayPerDocSignup) {
        req.flash('success', `Welcome! Your Pay-Per-Document billing workspace "${companyName}" is ready. Generate invoices or quotations anytime and pay KES ${platformSettings.payPerInvoicePrice} per document to unlock PDF download.`);
        res.redirect('/invoices/new');
        return;
      }

      req.flash('success', `Welcome! Your workspace "${companyName}" is ready on the ${result.planName} plan with a 30-day free trial.`);
      res.redirect('/dashboard');
    } catch (error) {
      authLogger.error('Registration error', { error: String(error) });
      next(error);
    }
  };

  /**
   * Initiate Google OAuth 2.0 Sign-In / Sign-Up with PKCE + CSRF state
   */
  startGoogleAuth = async (req: Request, res: Response): Promise<void> => {
    try {
      const settings = await PlatformPaymentSettingsModel.getSettings();
      const clientId = (settings.googleClientId || appConfig.google.clientId || '').trim();
      const clientSecret = (settings.googleClientSecret || appConfig.google.clientSecret || '').trim();

      if (!settings.googleOauthEnabled || !clientId || !clientSecret) {
        req.flash('warning', 'Google Sign-In is not configured yet. Please sign in with your email and password or contact the platform administrator.');
        res.redirect('/auth/login');
        return;
      }

      const mode = String(req.query.mode || '').toLowerCase() === 'pay_per_doc' ? 'pay_per_doc' : 'subscription';
      const state = crypto.randomBytes(32).toString('hex');
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

      (req.session as any).googleOAuth = {
        state,
        codeVerifier,
        mode,
        expiresAt: Date.now() + 10 * 60 * 1000,
      };

      const callbackUrl = appConfig.google.callbackUrl || `${appConfig.appUrl.replace(/\/$/, '')}/auth/google/callback`;
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', callbackUrl);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', 'openid email profile');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('prompt', 'select_account');

      req.session.save(() => {
        res.redirect(authUrl.toString());
      });
    } catch (error) {
      authLogger.error('Google OAuth start error', { error: String(error) });
      req.flash('error', 'Could not start Google Sign-In. Please try again.');
      res.redirect('/auth/login');
    }
  };

  /**
   * Handle Google OAuth 2.0 callback — verify state/PKCE, sign in or auto-provision workspace
   */
  handleGoogleCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const oauthSession = (req.session as any).googleOAuth;
      delete (req.session as any).googleOAuth;

      const returnedState = typeof req.query.state === 'string' ? req.query.state : '';
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

      if (oauthError) {
        req.flash('warning', 'Google Sign-In was cancelled.');
        res.redirect('/auth/login');
        return;
      }

      if (
        !oauthSession ||
        !oauthSession.state ||
        !returnedState ||
        Date.now() > Number(oauthSession.expiresAt || 0) ||
        oauthSession.state.length !== returnedState.length ||
        !crypto.timingSafeEqual(Buffer.from(oauthSession.state), Buffer.from(returnedState))
      ) {
        req.flash('error', 'Google Sign-In session expired or invalid. Please try again.');
        res.redirect('/auth/login');
        return;
      }

      if (!code) {
        req.flash('error', 'Missing authorization code from Google.');
        res.redirect('/auth/login');
        return;
      }

      const settings = await PlatformPaymentSettingsModel.getSettings();
      const clientId = (settings.googleClientId || appConfig.google.clientId || '').trim();
      const clientSecret = (settings.googleClientSecret || appConfig.google.clientSecret || '').trim();
      const callbackUrl = appConfig.google.callbackUrl || `${appConfig.appUrl.replace(/\/$/, '')}/auth/google/callback`;

      if (!clientId || !clientSecret) {
        req.flash('error', 'Google Sign-In credentials are unavailable.');
        res.redirect('/auth/login');
        return;
      }

      // Exchange code + PKCE verifier for access token
      const tokenParams = new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: 'authorization_code',
        code_verifier: oauthSession.codeVerifier,
      });

      const tokenRes = await axios.post('https://oauth2.googleapis.com/token', tokenParams.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 10000,
      });

      const accessToken = tokenRes.data?.access_token;
      if (!accessToken) {
        req.flash('error', 'Could not complete Google authentication.');
        res.redirect('/auth/login');
        return;
      }

      // Fetch verified user profile from Google OpenID Connect UserInfo
      const profileRes = await axios.get('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: 10000,
      });

      const profile = profileRes.data || {};
      const googleSub = String(profile.sub || '').trim();
      const email = String(profile.email || '').trim().toLowerCase();
      const emailVerified = profile.email_verified === true || profile.email_verified === 'true';

      if (!googleSub || !email || !emailVerified) {
        req.flash('error', 'Your Google account must have a verified email address to sign in.');
        res.redirect('/auth/login');
        return;
      }

      const firstName = String(profile.given_name || profile.name?.split(' ')[0] || email.split('@')[0] || 'User').trim().slice(0, 80);
      const lastName = String(profile.family_name || profile.name?.split(' ').slice(1).join(' ') || 'Account').trim().slice(0, 80);
      const avatarUrl = typeof profile.picture === 'string' && profile.picture.startsWith('https://') ? profile.picture : null;

      // 1. Check existing user by google_id or verified email
      let user = await UserModel.findByGoogleId(googleSub);
      if (!user) {
        user = await UserModel.findByEmail(email);
        if (user) {
          await UserModel.linkGoogleAccount(user.id, googleSub, avatarUrl);
        }
      }

      if (user) {
        if (!user.isActive) {
          req.flash('error', 'Your account is currently deactivated. Please contact support.');
          res.redirect('/auth/login');
          return;
        }

        if (user.role !== UserRole.SUPER_ADMIN && user.tenant && !user.tenant.isActive) {
          req.flash('error', 'Your organization account has been suspended. Please contact support.');
          res.redirect('/auth/login');
          return;
        }

        await UserModel.updateLastLogin(user.id);
        req.session.userId = user.id;
        req.session.tenantId = user.tenantId ?? null;
        req.session.role = user.role;

        await ActionLogService.record(req, {
          action: AuditAction.LOGIN,
          entityType: 'USER',
          entityId: user.id,
          description: `User ${user.email} signed in via Google`,
          metadata: { provider: 'GOOGLE', role: user.role },
        });

        const returnTo = req.session.returnTo || '/dashboard';
        delete req.session.returnTo;
        req.flash('success', `Welcome back, ${user.firstName}!`);
        res.redirect(returnTo);
        return;
      }

      // 2. Provision new workspace + TENANT_OWNER atomically for first-time Google sign-up
      const isPayPerDoc = oauthSession.mode === 'pay_per_doc' && settings.payPerDocEnabled;
      const workspaceName = `${firstName} ${lastName}`.trim() + ' Workspace';
      const baseSlug = (email.split('@')[0] || firstName)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'workspace';
      const existingSlug = await TenantModel.findBySlug(baseSlug);
      const finalSlug = existingSlug ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;
      const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(36).toString('hex'), 12);

      const created = await withTransaction(async (client) => {
        const tenant = await TenantModel.create(
          {
            name: workspaceName,
            slug: finalSlug,
            email,
            billingMode: isPayPerDoc ? 'PAY_PER_DOC' : 'SUBSCRIPTION',
          },
          client
        );

        const newUser = await UserModel.create(
          {
            tenantId: tenant.id,
            email,
            passwordHash: randomPasswordHash,
            firstName,
            lastName,
            avatarUrl,
            role: UserRole.TENANT_OWNER,
            googleId: googleSub,
            authProvider: 'GOOGLE',
          },
          client
        );

        if (!isPayPerDoc) {
          const starterPlan = await SubscriptionModel.findPlanByTier(SubscriptionTier.STARTER, client);
          if (starterPlan) {
            await SubscriptionModel.createTenantSubscription(
              {
                tenantId: tenant.id,
                planId: starterPlan.id,
                status: SubscriptionStatus.TRIAL,
                billingCycle: 'monthly',
                currentPeriodStart: new Date(),
                currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                autoRenew: true,
              },
              client
            );
          }
        }

        await AuditLogModel.create(
          {
            tenantId: tenant.id,
            userId: newUser.id,
            action: AuditAction.CREATE,
            entityType: 'Tenant',
            entityId: tenant.id,
            description: `New workspace "${workspaceName}" created via Google OAuth (${isPayPerDoc ? 'Pay-Per-Document' : '30-day Trial'})`,
            ipAddress: req.ip || 'unknown',
          },
          client
        );

        return { tenant, user: newUser };
      });

      req.session.userId = created.user.id;
      req.session.tenantId = created.tenant.id;
      req.session.role = created.user.role;

      if (isPayPerDoc) {
        req.flash('success', `Welcome, ${firstName}! Your Pay-Per-Document account is ready — create an invoice or quotation right away and pay KES ${settings.payPerInvoicePrice} per document to download.`);
        res.redirect('/invoices/new');
        return;
      }

      req.flash('success', `Welcome, ${firstName}! Your workspace is ready with a 30-day free trial.`);
      res.redirect('/dashboard');
    } catch (error) {
      authLogger.error('Google OAuth callback error', { error: String(error) });
      next(error);
    }
  };

  /**
   * Handle logout
   */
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
