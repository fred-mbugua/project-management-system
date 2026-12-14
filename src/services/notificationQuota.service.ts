// ══════════════════════════════════════════════════════════════════════
// Notification Quota Service
// Enforces per-package monthly limits for Platform-level Email & WhatsApp
// sends while allowing unlimited usage when tenants supply own credentials.
// ══════════════════════════════════════════════════════════════════════

import { SubscriptionModel } from '../models/subscription.model';
import { TenantModel } from '../models/tenant.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import {
  NotificationModel,
  NotificationChannel,
  getCurrentUsageMonth,
} from '../models/notification.model';

export interface ChannelQuotaStatus {
  channel: NotificationChannel;
  providerMode: 'PLATFORM' | 'TENANT_CUSTOM';
  isUnlimited: boolean;
  monthlyLimit: number | null;
  usedPlatformThisMonth: number;
  usedCustomThisMonth: number;
  remaining: number | null;
  percentUsed: number;
  isExhausted: boolean;
}

export interface TenantNotificationQuotaSummary {
  usageMonth: string;
  planName: string;
  billingMode: 'SUBSCRIPTION' | 'PAY_PER_DOC';
  subscriptionExempt: boolean;
  email: ChannelQuotaStatus;
  whatsapp: ChannelQuotaStatus;
  blockedQuotaCount: number;
}

export class NotificationQuotaService {
  static async getTenantQuotaSummary(
    tenantId: string,
    usageMonth: string = getCurrentUsageMonth()
  ): Promise<TenantNotificationQuotaSummary> {
    const [tenant, allowance, counts, platformSettings] = await Promise.all([
      TenantModel.findById(tenantId),
      SubscriptionModel.getTenantNotificationAllowance(tenantId),
      NotificationModel.getTenantMonthlyCounts(tenantId, usageMonth),
      PlatformPaymentSettingsModel.getSettings(),
    ]);

    const emailMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      tenant?.emailProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';
    const whatsappMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      tenant?.whatsappProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';

    const emailMonthlyLimit =
      allowance.billingMode === 'PAY_PER_DOC'
        ? platformSettings.payPerDocFreeEmails
        : allowance.freePlatformEmailsPerMonth;

    const whatsappMonthlyLimit =
      allowance.billingMode === 'PAY_PER_DOC'
        ? platformSettings.payPerDocFreeWhatsapp
        : allowance.freePlatformWhatsappPerMonth;

    const emailUnlimited = emailMode === 'TENANT_CUSTOM' || allowance.subscriptionExempt;
    const whatsappUnlimited = whatsappMode === 'TENANT_CUSTOM' || allowance.subscriptionExempt;

    const emailRemaining = emailUnlimited
      ? null
      : Math.max(0, emailMonthlyLimit - counts.platformEmailsSent);
    const whatsappRemaining = whatsappUnlimited
      ? null
      : Math.max(0, whatsappMonthlyLimit - counts.platformWhatsappSent);

    const emailPct = emailUnlimited
      ? 0
      : emailMonthlyLimit > 0
        ? Math.min(100, Math.round((counts.platformEmailsSent / emailMonthlyLimit) * 100))
        : 100;
    const whatsappPct = whatsappUnlimited
      ? 0
      : whatsappMonthlyLimit > 0
        ? Math.min(100, Math.round((counts.platformWhatsappSent / whatsappMonthlyLimit) * 100))
        : 100;

    return {
      usageMonth,
      planName: allowance.planName,
      billingMode: allowance.billingMode,
      subscriptionExempt: allowance.subscriptionExempt,
      email: {
        channel: 'EMAIL',
        providerMode: emailMode,
        isUnlimited: emailUnlimited,
        monthlyLimit: emailUnlimited ? null : emailMonthlyLimit,
        usedPlatformThisMonth: counts.platformEmailsSent,
        usedCustomThisMonth: counts.customEmailsSent,
        remaining: emailRemaining,
        percentUsed: emailPct,
        isExhausted: !emailUnlimited && counts.platformEmailsSent >= emailMonthlyLimit,
      },
      whatsapp: {
        channel: 'WHATSAPP',
        providerMode: whatsappMode,
        isUnlimited: whatsappUnlimited,
        monthlyLimit: whatsappUnlimited ? null : whatsappMonthlyLimit,
        usedPlatformThisMonth: counts.platformWhatsappSent,
        usedCustomThisMonth: counts.customWhatsappSent,
        remaining: whatsappRemaining,
        percentUsed: whatsappPct,
        isExhausted: !whatsappUnlimited && counts.platformWhatsappSent >= whatsappMonthlyLimit,
      },
      blockedQuotaCount: counts.blockedQuotaCount,
    };
  }

  /**
   * Check whether a tenant can dispatch one more Platform-level message on the given channel.
   */
  static async checkPlatformQuota(
    tenantId: string,
    channel: NotificationChannel,
    usageMonth: string = getCurrentUsageMonth()
  ): Promise<{
    allowed: boolean;
    used: number;
    limit: number | null;
    remaining: number | null;
    isExempt: boolean;
    planName: string;
    reason?: string;
  }> {
    const [allowance, used, platformSettings] = await Promise.all([
      SubscriptionModel.getTenantNotificationAllowance(tenantId),
      NotificationModel.countPlatformUsageForMonth(tenantId, channel, usageMonth),
      PlatformPaymentSettingsModel.getSettings(),
    ]);

    if (allowance.subscriptionExempt) {
      return {
        allowed: true,
        used,
        limit: null,
        remaining: null,
        isExempt: true,
        planName: allowance.planName,
      };
    }

    const limit =
      channel === 'EMAIL'
        ? allowance.billingMode === 'PAY_PER_DOC'
          ? platformSettings.payPerDocFreeEmails
          : allowance.freePlatformEmailsPerMonth
        : allowance.billingMode === 'PAY_PER_DOC'
          ? platformSettings.payPerDocFreeWhatsapp
          : allowance.freePlatformWhatsappPerMonth;

    if (used >= limit) {
      const channelLabel = channel === 'EMAIL' ? 'platform emails' : 'platform WhatsApp messages';
      const setupHint =
        channel === 'EMAIL'
          ? 'configure your own SMTP email credentials'
          : 'connect your own WhatsApp Business API credentials';
      return {
        allowed: false,
        used,
        limit,
        remaining: 0,
        isExempt: false,
        planName: allowance.planName,
        reason: `Monthly free quota for ${channelLabel} reached (${used}/${limit} on ${allowance.planName}). Upgrade your plan or ${setupHint} in Workspace Settings for unlimited sending.`,
      };
    }

    return {
      allowed: true,
      used,
      limit,
      remaining: Math.max(0, limit - used),
      isExempt: false,
      planName: allowance.planName,
    };
  }
}

export default NotificationQuotaService;
