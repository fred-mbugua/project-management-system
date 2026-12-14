// ══════════════════════════════════════════════════════════════════════
// Authentication & Onboarding Service
// Handles credential login, tenant registration, and Google OAuth PKCE flow
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import axios from 'axios';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { UserModel } from '../models/user.model';
import { TenantModel } from '../models/tenant.model';
import { SubscriptionModel } from '../models/subscription.model';
import { UserRole } from '../models/types';
import { resolveUsdPrice } from '../utils/pricingCurrency';

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const registerSchema = z
  .object({
    companyName: z.string().min(2, 'Company name must be at least 2 characters'),
    email: z.string().email('Please enter a valid email address'),
    password: z.string().min(8, 'Password must be at least 8 characters'),
    confirmPassword: z.string().min(1, 'Please confirm your password'),
    firstName: z.string().min(1, 'First name is required'),
    lastName: z.string().min(1, 'Last name is required'),
    phone: z.string().optional(),
    planId: z.string().optional(),
    billingCycle: z.enum(['monthly', 'annual']).optional().default('monthly'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

// bcrypt hash (cost 12) of a random string, used to equalise timing for unknown accounts.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 12);

export class AuthService {
  static async getLoginViewData() {
    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    const exchangeRate = platformSettings.paypalExchangeRate || 130;
    const googleConfigured = Boolean(
      platformSettings.googleOauthEnabled &&
        platformSettings.googleClientId &&
        platformSettings.googleClientSecret
    );
    const payPerInvoicePriceUsd = resolveUsdPrice(
      platformSettings.payPerInvoicePrice,
      platformSettings.payPerInvoicePriceUsd,
      exchangeRate,
      0.1
    );
    return {
      googleConfigured,
      payPerDocEnabled: platformSettings.payPerDocEnabled,
      payPerInvoicePrice: platformSettings.payPerInvoicePrice,
      payPerInvoicePriceUsd,
      exchangeRate,
    };
  }

  static async authenticateLocalUser(body: Record<string, any>): Promise<{
    success: boolean;
    error?: string;
    user?: any;
    isSubscriptionExpired?: boolean;
  }> {
    const validation = loginSchema.safeParse(body);
    if (!validation.success) {
      return {
        success: false,
        error: validation.error.issues.map((e: any) => e.message).join('. '),
      };
    }

    const { email, password } = validation.data;
    const user = await UserModel.findByEmail(email);

    if (!user || !user.isActive || !user.passwordHash) {
      // Spend the same bcrypt time as a real check so response timing does not reveal
      // which email addresses have accounts.
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return { success: false, error: 'Invalid email or password.' };
    }

    const isValidPassword = await bcrypt.compare(password, user.passwordHash);
    if (!isValidPassword) {
      return { success: false, error: 'Invalid email or password.' };
    }

    let isSubscriptionExpired = false;
    const fullTenant =
      user.role !== UserRole.SUPER_ADMIN && user.tenantId
        ? await TenantModel.findById(user.tenantId)
        : null;
    const isExempt = Boolean(fullTenant?.subscriptionExempt);
    const isPayPerDoc = !isExempt && fullTenant?.billingMode === 'PAY_PER_DOC';
    if (user.role !== UserRole.SUPER_ADMIN && user.tenantId && !isExempt && !isPayPerDoc) {
      const sub = await SubscriptionModel.findByTenantId(user.tenantId);
      if (!sub) {
        isSubscriptionExpired = true;
      } else if (
        sub.status === 'EXPIRED' ||
        sub.status === 'CANCELLED' ||
        sub.status === 'CANCELED' ||
        (sub.currentPeriodEnd && new Date(sub.currentPeriodEnd) < new Date())
      ) {
        isSubscriptionExpired = true;
      }
    }

    if (user.role !== UserRole.SUPER_ADMIN && user.tenant && !user.tenant.isActive && !isSubscriptionExpired && !isExempt) {
      return {
        success: false,
        error: 'Your organization account has been suspended by the platform administrator. Please contact support.',
      };
    }

    await UserModel.updateLastLogin(user.id);
    return { success: true, user, isSubscriptionExpired };
  }

  static async getRegisterViewData(requestedPlanRaw: string) {
    const [activePlans, platformSettings] = await Promise.all([
      SubscriptionModel.findAllActivePlans(),
      PlatformPaymentSettingsModel.getSettings(),
    ]);

    const exchangeRate = platformSettings.paypalExchangeRate || 130;

    const plans = activePlans.map((p: any) => {
      const kesPrice = Number(p.price ?? p.monthlyPrice ?? 0);
      return {
        id: p.id,
        name: p.name,
        tier: p.tier,
        monthlyPrice: p.monthlyPrice,
        annualPrice: p.annualPrice,
        price: kesPrice,
        priceUsd: resolveUsdPrice(kesPrice, p.priceUsd, exchangeRate, 1),
        description: p.description,
        maxUsers: p.maxUsers,
        maxProjects: p.maxProjects,
        maxStorageMb: p.maxStorageMb,
        features: typeof p.features === 'string' ? JSON.parse(p.features) : (p.features || {}),
      };
    });

    const googleConfigured = Boolean(
      platformSettings.googleOauthEnabled &&
        platformSettings.googleClientId &&
        platformSettings.googleClientSecret
    );

    const payPerInvoicePriceUsd = resolveUsdPrice(
      platformSettings.payPerInvoicePrice,
      platformSettings.payPerInvoicePriceUsd,
      exchangeRate,
      0.1
    );
    const payPerQuotationPriceUsd = resolveUsdPrice(
      platformSettings.payPerQuotationPrice,
      platformSettings.payPerQuotationPriceUsd,
      exchangeRate,
      0.1
    );

    return {
      plans,
      requestedPlan: (requestedPlanRaw || '').trim().toLowerCase(),
      googleConfigured,
      payPerDocEnabled: platformSettings.payPerDocEnabled,
      payPerInvoicePrice: platformSettings.payPerInvoicePrice,
      payPerQuotationPrice: platformSettings.payPerQuotationPrice,
      payPerInvoicePriceUsd,
      payPerQuotationPriceUsd,
      exchangeRate,
    };
  }

  static async registerWorkspace(body: Record<string, any>, ipAddress: string): Promise<{
    success: boolean;
    error?: string;
    tenant?: any;
    user?: any;
    planName?: string;
    isPayPerDocSignup?: boolean;
    payPerInvoicePrice?: number;
    payPerInvoicePriceUsd?: number;
  }> {
    const validation = registerSchema.safeParse(body);
    if (!validation.success) {
      return {
        success: false,
        error: validation.error.issues.map((e: any) => e.message).join('. '),
      };
    }

    const { companyName, email, password, firstName, lastName, phone, planId, billingCycle } = validation.data;

    const existingUser = await UserModel.findByEmail(email);
    if (existingUser) {
      return { success: false, error: 'An account with this email already exists.' };
    }

    const slug = companyName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const existingTenant = await TenantModel.findBySlug(slug);
    const finalSlug = existingTenant ? `${slug}-${Date.now().toString(36)}` : slug;

    const passwordHash = await bcrypt.hash(password, 12);
    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    const isPayPerDocSignup = planId === 'pay_per_doc' && platformSettings.payPerDocEnabled;

    const result = await TenantModel.provisionWorkspaceTx({
      companyName,
      slug: finalSlug,
      email: email.toLowerCase(),
      phone: phone || null,
      firstName,
      lastName,
      passwordHash,
      authProvider: 'LOCAL',
      isPayPerDoc: isPayPerDocSignup,
      planId,
      billingCycle,
      auditDescriptionBuilder: (planName) =>
        `New tenant "${companyName}" registered on ${planName} by ${firstName} ${lastName}`,
      ipAddress,
    });

    const exchangeRate = platformSettings.paypalExchangeRate || 130;
    return {
      success: true,
      tenant: result.tenant,
      user: result.user,
      planName: result.planName,
      isPayPerDocSignup,
      payPerInvoicePrice: platformSettings.payPerInvoicePrice,
      payPerInvoicePriceUsd: resolveUsdPrice(
        platformSettings.payPerInvoicePrice,
        platformSettings.payPerInvoicePriceUsd,
        exchangeRate,
        0.1
      ),
    };
  }

  static async prepareGoogleAuthRedirect(modeRaw: string): Promise<{
    configured: boolean;
    authUrl?: string;
    oauthSession?: { state: string; codeVerifier: string; mode: string; expiresAt: number };
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    const clientId = (settings.googleClientId || appConfig.google.clientId || '').trim();
    const clientSecret = (settings.googleClientSecret || appConfig.google.clientSecret || '').trim();

    if (!settings.googleOauthEnabled || !clientId || !clientSecret) {
      return { configured: false };
    }

    const mode = String(modeRaw || '').toLowerCase() === 'pay_per_doc' ? 'pay_per_doc' : 'subscription';
    const state = crypto.randomBytes(32).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const callbackUrl =
      appConfig.google.callbackUrl || `${appConfig.appUrl.replace(/\/$/, '')}/auth/google/callback`;
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', callbackUrl);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');

    return {
      configured: true,
      authUrl: authUrl.toString(),
      oauthSession: {
        state,
        codeVerifier,
        mode,
        expiresAt: Date.now() + 10 * 60 * 1000,
      },
    };
  }

  static async completeGoogleCallback(params: {
    oauthSession: any;
    returnedState: string;
    code: string;
    oauthError: string;
    ipAddress: string;
  }): Promise<{
    success: boolean;
    flashType?: 'warning' | 'error';
    error?: string;
    isNewWorkspace?: boolean;
    isPayPerDoc?: boolean;
    payPerInvoicePrice?: number;
    payPerInvoicePriceUsd?: number;
    user?: any;
    tenant?: any;
    firstName?: string;
  }> {
    if (params.oauthError) {
      return { success: false, flashType: 'warning', error: 'Google sign-in was cancelled.' };
    }

    const { oauthSession, returnedState, code } = params;
    if (
      !oauthSession ||
      !oauthSession.state ||
      !returnedState ||
      Date.now() > Number(oauthSession.expiresAt || 0) ||
      oauthSession.state.length !== returnedState.length ||
      !crypto.timingSafeEqual(Buffer.from(oauthSession.state), Buffer.from(returnedState))
    ) {
      return { success: false, flashType: 'error', error: 'Google sign-in session expired or invalid. Please try again.' };
    }

    if (!code) {
      return { success: false, flashType: 'error', error: 'Missing authorization code from Google.' };
    }

    const settings = await PlatformPaymentSettingsModel.getSettings();
    const clientId = (settings.googleClientId || appConfig.google.clientId || '').trim();
    const clientSecret = (settings.googleClientSecret || appConfig.google.clientSecret || '').trim();
    const callbackUrl =
      appConfig.google.callbackUrl || `${appConfig.appUrl.replace(/\/$/, '')}/auth/google/callback`;

    if (!clientId || !clientSecret) {
      return { success: false, flashType: 'error', error: 'Google sign-in credentials are unavailable.' };
    }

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
      return { success: false, flashType: 'error', error: 'Could not complete Google authentication.' };
    }

    const profileRes = await axios.get('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 10000,
    });

    const profile = profileRes.data || {};
    const googleSub = String(profile.sub || '').trim();
    const email = String(profile.email || '').trim().toLowerCase();
    const emailVerified = profile.email_verified === true || profile.email_verified === 'true';

    if (!googleSub || !email || !emailVerified) {
      return {
        success: false,
        flashType: 'error',
        error: 'Your Google account must have a verified email address to sign in.',
      };
    }

    const firstName = String(profile.given_name || profile.name?.split(' ')[0] || email.split('@')[0] || 'User')
      .trim()
      .slice(0, 80);
    const lastName = String(profile.family_name || profile.name?.split(' ').slice(1).join(' ') || 'Account')
      .trim()
      .slice(0, 80);
    const avatarUrl =
      typeof profile.picture === 'string' && profile.picture.startsWith('https://') ? profile.picture : null;

    let user = await UserModel.findByGoogleId(googleSub);
    if (!user) {
      user = await UserModel.findByEmail(email);
      if (user) {
        await UserModel.linkGoogleAccount(user.id, googleSub, avatarUrl);
      }
    }

    if (user) {
      if (!user.isActive) {
        return {
          success: false,
          flashType: 'error',
          error: 'Your account is currently deactivated. Please contact support.',
        };
      }
      if (user.role !== UserRole.SUPER_ADMIN && user.tenant && !user.tenant.isActive) {
        return {
          success: false,
          flashType: 'error',
          error: 'Your organization account has been suspended. Please contact support.',
        };
      }
      await UserModel.updateLastLogin(user.id);
      return { success: true, isNewWorkspace: false, user };
    }

    const isPayPerDoc = oauthSession.mode === 'pay_per_doc' && settings.payPerDocEnabled;
    const workspaceName = `${firstName} ${lastName}`.trim() + ' Workspace';
    const baseSlug =
      (email.split('@')[0] || firstName)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'workspace';
    const existingSlug = await TenantModel.findBySlug(baseSlug);
    const finalSlug = existingSlug ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;
    const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(36).toString('hex'), 12);

    const created = await TenantModel.provisionWorkspaceTx({
      companyName: workspaceName,
      slug: finalSlug,
      email,
      firstName,
      lastName,
      passwordHash: randomPasswordHash,
      avatarUrl,
      googleId: googleSub,
      authProvider: 'GOOGLE',
      isPayPerDoc,
      auditDescriptionBuilder: () =>
        `New workspace "${workspaceName}" created via Google OAuth (${isPayPerDoc ? 'Pay-Per-Document' : '30-day Trial'})`,
      ipAddress: params.ipAddress,
    });

    const exchangeRate = settings.paypalExchangeRate || 130;
    return {
      success: true,
      isNewWorkspace: true,
      isPayPerDoc,
      payPerInvoicePrice: settings.payPerInvoicePrice,
      payPerInvoicePriceUsd: resolveUsdPrice(
        settings.payPerInvoicePrice,
        settings.payPerInvoicePriceUsd,
        exchangeRate,
        0.1
      ),
      user: created.user,
      tenant: created.tenant,
      firstName,
    };
  }
}

export default AuthService;
