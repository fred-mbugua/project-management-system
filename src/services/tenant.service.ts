// ══════════════════════════════════════════════════════════════════════
// Tenant Context & Access Resolution Service
// Encapsulates tenant resolution, subscription state, and billing mode rules
// ══════════════════════════════════════════════════════════════════════

import { TenantModel } from '../models/tenant.model';
import { SubscriptionModel } from '../models/subscription.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { Tenant } from '../models/types';

export interface ResolvedTenantContext {
  tenant: Tenant | null;
  subscription: any | null;
  platformSettings: any;
  isSuperAdmin: boolean;
  isExempt: boolean;
  isPayPerDocMode: boolean;
  isCancelled: boolean;
  isSubscriptionExpired: boolean;
  isSubscriptionRestricted: boolean;
}

const PAY_PER_DOC_ALLOWED_PREFIXES = [
  '/dashboard',
  '/invoices',
  '/quotations',
  '/clients',
  '/search',
  '/settings',
  '/profile',
  '/subscription',
  '/auth',
];

export class TenantService {
  static async resolveSuperAdminContext(preferredTenantId?: string): Promise<ResolvedTenantContext> {
    let tenant: Tenant | null = null;
    if (preferredTenantId) {
      tenant = await TenantModel.findById(preferredTenantId);
    }
    if (!tenant) {
      const firstId = await TenantModel.findFirstActiveId();
      if (firstId) {
        tenant = await TenantModel.findById(firstId);
      }
    }
    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    return {
      tenant,
      subscription: null,
      platformSettings,
      isSuperAdmin: true,
      isExempt: false,
      isPayPerDocMode: false,
      isCancelled: false,
      isSubscriptionExpired: false,
      isSubscriptionRestricted: false,
    };
  }

  static async resolveUserTenantContext(tenantId: string): Promise<ResolvedTenantContext | null> {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return null;

    const subscription = await SubscriptionModel.findByTenantWithPlan(tenantId);
    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    const isExempt = Boolean(tenant.subscriptionExempt);
    const isPayPerDocMode = !isExempt && tenant.billingMode === 'PAY_PER_DOC';
    const isCancelled = Boolean(
      !isExempt &&
      !isPayPerDocMode &&
      subscription &&
      (subscription.status === 'CANCELLED' || subscription.status === 'CANCELED')
    );
    const isSubscriptionExpired = Boolean(
      !isExempt &&
      !isPayPerDocMode &&
      !isCancelled &&
      subscription &&
      (subscription.status === 'EXPIRED' ||
        (subscription.current_period_end && new Date(subscription.current_period_end) < new Date()))
    );
    const isSubscriptionRestricted = Boolean(
      !isExempt &&
      !isPayPerDocMode &&
      (isSubscriptionExpired || isCancelled || !subscription)
    );

    return {
      tenant,
      subscription,
      platformSettings,
      isSuperAdmin: false,
      isExempt,
      isPayPerDocMode,
      isCancelled,
      isSubscriptionExpired,
      isSubscriptionRestricted,
    };
  }

  static isAllowedInPayPerDocMode(originalUrl: string): boolean {
    const originalPath = originalUrl.split('?')[0];
    return PAY_PER_DOC_ALLOWED_PREFIXES.some(
      (prefix) => originalPath === prefix || originalPath.startsWith(prefix + '/')
    );
  }

  static isAllowedWhenExpired(originalUrl: string): boolean {
    const originalPath = originalUrl.split('?')[0];
    return originalPath.startsWith('/subscription') || originalPath === '/auth/logout';
  }

  /**
   * Read-only access policy for unpaid / expired / cancelled workspaces:
   * - Allows viewing existing records across the workspace (GET/HEAD except create/edit pages)
   * - Allows single Pay-Per-Document invoice & quotation generation, unlocking, and editing
   * - Blocks all other creations & mutations so middleware redirects to /subscription/pay
   */
  static isAllowedInReadOnlyMode(
    method: string,
    originalUrl: string,
    payPerDocEnabled: boolean
  ): boolean {
    const upperMethod = String(method || 'GET').toUpperCase();
    const pathOnly = String(originalUrl || '').split('?')[0].replace(/\/+$/, '') || '/';

    // 1. Subscription renewal, authentication, and personal profile remain accessible
    if (
      pathOnly === '/subscription' ||
      pathOnly.startsWith('/subscription/') ||
      pathOnly.startsWith('/auth/') ||
      pathOnly === '/profile' ||
      pathOnly.startsWith('/profile/')
    ) {
      return true;
    }

    // 2. Single Pay-Per-Document Invoice & Quotation generation / unlock / edit exception
    if (payPerDocEnabled) {
      const isSingleDocPath =
        /^\/(?:invoices|quotations)\/new$/i.test(pathOnly) ||
        /^\/(?:invoices|quotations)\/[^/]+\/unlock(?:\/[^/]+)?$/i.test(pathOnly) ||
        /^\/(?:invoices|quotations)\/[^/]+\/edit$/i.test(pathOnly) ||
        /^\/invoices\/[^/]+\/(?:customize|toggle-vat)$/i.test(pathOnly) ||
        /^\/quotations\/[^/]+\/(?:update-tax|convert)$/i.test(pathOnly);

      if (isSingleDocPath) {
        return true;
      }
    }

    // 3. View-only access for GET/HEAD requests — block create/edit form pages
    if (upperMethod === 'GET' || upperMethod === 'HEAD') {
      const isCreateOrEditForm = /(?:^|\/)(?:new|create|edit|add)(?:\/|$)/i.test(pathOnly);
      return !isCreateOrEditForm;
    }

    // 4. All other state-changing operations are blocked when subscription is inactive
    return false;
  }
}

export default TenantService;
