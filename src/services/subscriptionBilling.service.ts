// ══════════════════════════════════════════════════════════════════════
// Subscription Billing & Expiration Management Engine
// Checks package periods, deactivates expired tenants, dispatches invoices,
// and sends daily reminder emails during the final 3 days before expiration.
// ══════════════════════════════════════════════════════════════════════

import emailService from './email.service';
import logger from '../utils/logger';
import { formatKES } from '../utils/taxCalculator';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { SubscriptionModel } from '../models/subscription.model';
import { TenantCardModel } from '../models/tenantCard.model';
import PaystackBillingService, { isPaystackConfigured } from './paystackBilling.service';
import { isPlatformC2bConfigured } from './platformMpesaC2b.service';

const billingLogger = logger.child('SubscriptionBillingService');

export interface ExpirationCheckResult {
  totalScanned: number;
  totalDeactivated: number;
  autoRenewed: number;
  autoRenewalFailed: number;
  invoicesGenerated: number;
  details: Array<{
    tenantId: string;
    tenantName: string;
    planName: string;
    invoiceNumber: string;
    amount: number;
    ownerEmail: string;
    status?: 'AUTO_RENEWED' | 'EXPIRED';
    cardError?: string;
  }>;
}

export interface RemindersCheckResult {
  totalScanned: number;
  remindersSent: number;
  details: Array<{
    tenantId: string;
    tenantName: string;
    planName: string;
    daysRemaining: number;
    recipientEmail: string;
  }>;
}

export class SubscriptionBillingService {
  private timer: NodeJS.Timeout | null = null;
  private isRunning: boolean = false;

  /**
   * Scan active subscriptions expiring within the next 3 days.
   * Dispatches a single reminder email per calendar day for the final 3 days (3 days, 2 days, 1 day remaining).
   */
  async checkAndSendExpiringReminders(): Promise<RemindersCheckResult> {
    billingLogger.info('🔍 Initiating 3-day subscription expiration reminder scan...');

    const result: RemindersCheckResult = {
      totalScanned: 0,
      remindersSent: 0,
      details: [],
    };

    try {
      const expiringRows = await SubscriptionModel.findExpiringWithin3Days();
      result.totalScanned = expiringRows.length;

      if (expiringRows.length === 0) {
        billingLogger.info('✅ No subscriptions expiring in the next 3 days.');
        return result;
      }

      billingLogger.info(`Found ${expiringRows.length} subscription(s) ending within 3 days. Checking daily reminder status...`);

      for (const row of expiringRows) {
        try {
          const tenantId = row.tenant_id;
          const subId = row.subscription_id;
          const tenantName = row.tenant_name;
          const planName = row.plan_name;
          const amount = parseFloat(row.plan_price || 0);
          const recipientEmail = row.owner_email || row.tenant_email;
          const recipientName = row.owner_first_name
            ? `${row.owner_first_name} ${row.owner_last_name || ''}`.trim()
            : tenantName;
          const expiryDate = new Date(row.current_period_end);

          // Calculate calendar days remaining (3, 2, or 1)
          const diffMs = expiryDate.getTime() - Date.now();
          const daysRemaining = Math.max(1, Math.min(3, Math.ceil(diffMs / (1000 * 60 * 60 * 24))));

          const alreadySentToday = await SubscriptionModel.hasReminderSentToday(subId);

          if (alreadySentToday) {
            billingLogger.debug(`Tenant "${tenantName}" has already received their daily reminder for today (${daysRemaining} days left).`);
            continue;
          }

          if (!recipientEmail) {
            billingLogger.warn(`No valid email found for tenant ${tenantName} to send reminder.`);
            continue;
          }

          // Fetch active payment settings to display in reminder
          const paymentSettings = await PlatformPaymentSettingsModel.getSettings();
          const paymentInstructions = paymentSettings.mpesaEnabled
            ? `M-Pesa: Pay to ${paymentSettings.mpesaShortcodeType} ${paymentSettings.mpesaShortcode}.`
            : '';

          const paymentUrl = `${appConfig.appUrl}/subscription/pay`;

          const emailHtml = emailService.generateSubscriptionReminderEmailHtml({
            tenantName,
            recipientName,
            planName,
            daysRemaining,
            expiryDateFormatted: expiryDate.toLocaleDateString('en-KE', { dateStyle: 'full' }),
            amountFormatted: formatKES(amount),
            paymentUrl,
            paymentInstructions,
          });

          const subject = daysRemaining === 1
            ? `⚠️ Urgent: Subscription for ${tenantName} expires tomorrow / today`
            : `Reminder: Subscription for ${tenantName} expires in ${daysRemaining} days`;

          const sent = await emailService.sendEmail({
            to: recipientEmail,
            subject,
            html: emailHtml,
          });

          if (sent) {
            await SubscriptionModel.recordReminderSent(tenantId, subId, daysRemaining, recipientEmail);

            result.remindersSent++;
            result.details.push({
              tenantId,
              tenantName,
              planName,
              daysRemaining,
              recipientEmail,
            });

            billingLogger.info(`📧 Dispatched Day-${daysRemaining} expiration reminder email to ${recipientEmail} (${tenantName})`);
          }
        } catch (itemErr: any) {
          billingLogger.error(`Error processing expiring reminder for tenant ${row.tenant_id}`, { error: itemErr.message });
        }
      }

      billingLogger.info(`🏁 Reminder scan completed: ${result.remindersSent} emails sent today.`);
      return result;
    } catch (error: any) {
      billingLogger.error('Failed to run subscription reminder scan', { error: error.message });
      throw error;
    }
  }

  /**
   * Scan all active tenant subscriptions, deactivate expired accounts,
   * generate renewal subscription invoices, and dispatch emails with payment instructions.
   */
  async checkAndEnforceExpiredSubscriptions(): Promise<ExpirationCheckResult> {
    billingLogger.info('🔍 Initiating scheduled subscription expiration check...');

    const result: ExpirationCheckResult = {
      totalScanned: 0,
      totalDeactivated: 0,
      autoRenewed: 0,
      autoRenewalFailed: 0,
      invoicesGenerated: 0,
      details: [],
    };

    try {
      const expiredRows = await SubscriptionModel.findExpiredActiveSubscriptions();
      result.totalScanned = expiredRows.length;

      if (expiredRows.length === 0) {
        billingLogger.info('✅ No newly expired subscriptions detected.');
        return result;
      }

      billingLogger.warn(`⚠️ Detected ${expiredRows.length} expired subscription(s). Proceeding with deactivation & auto-invoicing.`);

      const paymentSettings = await PlatformPaymentSettingsModel.getSettings();

      for (const row of expiredRows) {
        try {
          const tenantId = row.tenant_id;
          const tenantName = row.tenant_name;
          const planName = row.plan_name;
          const amount = parseFloat(row.plan_price || 0);
          const intervalMonths = parseInt(row.interval_months, 10) || 1;
          const recipientEmail = row.owner_email || row.tenant_email;
          const recipientName = row.owner_first_name ? `${row.owner_first_name} ${row.owner_last_name || ''}`.trim() : tenantName;

          // Check if an existing UNPAID invoice already exists for this tenant
          let existingInvoice = await SubscriptionModel.findLatestUnpaidInvoice(tenantId);

          let invoiceNumber: string;
          let dueDate: Date;

          if (existingInvoice) {
            invoiceNumber = existingInvoice.invoice_number;
            dueDate = new Date(existingInvoice.due_date);
          } else {
            const year = new Date().getFullYear();
            const rand = Math.floor(100000 + Math.random() * 900000);
            invoiceNumber = `SUB-INV-${year}-${rand}`;
            dueDate = new Date();
            dueDate.setDate(dueDate.getDate() + 7);
          }

          const periodStart = new Date(row.current_period_end);
          const periodEnd = new Date(periodStart);
          periodEnd.setMonth(periodEnd.getMonth() + intervalMonths);

          const paymentUrl = `${appConfig.appUrl}/subscription/pay`;

          // ── Attempt Automated Repeated Card Billing via Paystack ──
          let autoChargeError: string | null = null;
          if (row.auto_renew !== false && amount > 0 && isPaystackConfigured(paymentSettings)) {
            const defaultCard = await TenantCardModel.findDefaultForTenant(tenantId);
            if (defaultCard) {
              // Ensure an unpaid invoice row exists before attempting automated charge
              if (!existingInvoice) {
                existingInvoice = await SubscriptionModel.createSubscriptionInvoice({
                  tenantId,
                  planId: row.plan_id,
                  invoiceNumber,
                  amount,
                  periodStart,
                  periodEnd,
                  dueDate,
                });
                result.invoicesGenerated++;
              }

              const chargeOutcome = await PaystackBillingService.chargeSavedCard({
                tenantId,
                invoiceId: existingInvoice.id,
                cardId: defaultCard.id,
                chargeType: 'AUTO_RENEWAL',
              });

              if (chargeOutcome.success) {
                result.autoRenewed++;
                result.details.push({
                  tenantId,
                  tenantName,
                  planName,
                  invoiceNumber,
                  amount,
                  ownerEmail: recipientEmail,
                  status: 'AUTO_RENEWED',
                });
                billingLogger.info(
                  `💳 Auto-renewed subscription for "${tenantName}" via Paystack saved card (${defaultCard.cardBrand} •••• ${defaultCard.last4}).`
                );
                continue;
              }

              result.autoRenewalFailed++;
              autoChargeError =
                chargeOutcome.errorMessage ||
                chargeOutcome.message ||
                'Your default saved card could not be charged.';
              billingLogger.warn(
                `❌ Automated Paystack renewal failed for "${tenantName}": ${autoChargeError}`
              );
            }
          }

          const paymentLines: string[] = [
            `Please make payment for your ${planName} subscription renewal:`,
          ];
          if (isPlatformC2bConfigured(paymentSettings)) {
            paymentLines.push(
              `1. Safaricom M-Pesa Paybill / Till:`,
              `   • Shortcode: ${paymentSettings.mpesaC2bShortcode || paymentSettings.mpesaShortcode} (${paymentSettings.mpesaShortcodeType})`,
              `   • Account No: ${invoiceNumber}`,
              `   • Amount: KES ${amount.toLocaleString()}`
            );
          }
          paymentLines.push(
            `Online Renewal Portal:`,
            `   • Visit: ${paymentUrl}`,
            `   • Pay via M-Pesa STK Push, Paystack Card, or PayPal.`,
            ``,
            `Upon settlement, your workspace will be immediately reactivated automatically.`
          );
          const paymentInstructions = paymentLines.join('\n');

          await SubscriptionModel.expireTenantSubscriptionTx({
            tenantId,
            tenantName,
            subscriptionId: row.subscription_id,
            planId: row.plan_id,
            planName,
            invoiceNumber,
            amount,
            periodStart,
            periodEnd,
            dueDate,
            paymentInstructions,
            createInvoice: !existingInvoice,
          });
          if (!existingInvoice) {
            result.invoicesGenerated++;
          }

          result.totalDeactivated++;
          result.details.push({
            tenantId,
            tenantName,
            planName,
            invoiceNumber,
            amount,
            ownerEmail: recipientEmail,
            status: 'EXPIRED',
            cardError: autoChargeError || undefined,
          });

          // 5. Send renewal invoice email with payment instructions, card failure reason (if any), and direct payment link
          if (recipientEmail) {
            const emailHtml = this.generateExpiredInvoiceEmailHtml({
              tenantName,
              recipientName,
              planName,
              invoiceNumber,
              amountFormatted: formatKES(amount),
              dueDateFormatted: dueDate.toLocaleDateString('en-KE', { dateStyle: 'medium' }),
              paymentInstructions,
              paymentUrl,
              cardErrorMessage: autoChargeError || undefined,
            });

            const emailSubject = autoChargeError
              ? `Card Payment Failed: Subscription Renewal for ${tenantName} - Invoice ${invoiceNumber}`
              : `Action Required: Subscription Expired for ${tenantName} - Invoice ${invoiceNumber}`;

            const sent = await emailService.sendEmail({
              to: recipientEmail,
              subject: emailSubject,
              html: emailHtml,
            });
            if (sent) {
              billingLogger.info(`📧 Dispatched renewal invoice email to ${recipientEmail} for tenant ${tenantName}`);
            } else {
              billingLogger.warn(`Renewal invoice email delivery failed for ${recipientEmail} (tenant ${tenantName})`);
            }
          }
        } catch (itemErr: any) {
          billingLogger.error(`Error processing expired subscription for tenant ${row.tenant_id}`, { error: itemErr.message });
        }
      }

      billingLogger.info(`🏁 Expiration check completed: ${result.totalDeactivated} accounts deactivated, ${result.invoicesGenerated} invoices generated.`);
      return result;
    } catch (error: any) {
      billingLogger.error('Failed to run subscription expiration check', { error: error.message });
      throw error;
    }
  }

  /**
   * Run all scheduled subscription checks:
   * 1. 3-day reminder scans (ensuring 1 email per calendar day per subscription)
   * 2. Expiration checks and deactivation
   */
  async runAllSubscriptionJobs(): Promise<void> {
    if (this.isRunning) {
      billingLogger.warn('Skipping scheduled subscription scan: previous scan still in progress.');
      return;
    }

    this.isRunning = true;
    try {
      try {
        await this.checkAndSendExpiringReminders();
      } catch {
        // Error already logged inside checkAndSendExpiringReminders
      }

      try {
        await this.checkAndEnforceExpiredSubscriptions();
      } catch {
        // Error already logged inside checkAndEnforceExpiredSubscriptions
      }
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Start recurring background timer (checks every 1 hour)
   */
  startScheduledChecker(intervalMs: number = 60 * 60 * 1000): void {
    if (this.timer) {
      clearInterval(this.timer);
    }

    billingLogger.info('⏰ Subscription billing & 3-day reminder scheduled background service activated.');

    // Initial check after 15 seconds
    setTimeout(() => {
      this.runAllSubscriptionJobs().catch((err) => {
        billingLogger.warn('Initial subscription job error:', { error: err.message });
      });
    }, 15000);

    // Periodic interval (every 1 hour)
    this.timer = setInterval(() => {
      this.runAllSubscriptionJobs().catch((err) => {
        billingLogger.error('Scheduled subscription job error:', { error: err.message });
      });
    }, intervalMs);
  }

  /**
   * Stop scheduled timer
   */
  stopScheduledChecker(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private escapeHtml(str: unknown): string {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Generate clean HTML email for expired subscription invoice & payment instructions
   */
  private generateExpiredInvoiceEmailHtml(params: {
    tenantName: string;
    recipientName: string;
    planName: string;
    invoiceNumber: string;
    amountFormatted: string;
    dueDateFormatted: string;
    paymentInstructions: string;
    paymentUrl: string;
    cardErrorMessage?: string;
  }): string {
    const safeTenant = this.escapeHtml(params.tenantName);
    const safeRecipient = this.escapeHtml(params.recipientName);
    const safePlan = this.escapeHtml(params.planName);
    const safeInvoice = this.escapeHtml(params.invoiceNumber);
    const safeAmount = this.escapeHtml(params.amountFormatted);
    const safeDueDate = this.escapeHtml(params.dueDateFormatted);
    const safeInstructions = this.escapeHtml(params.paymentInstructions);
    const safePaymentUrl = this.escapeHtml(params.paymentUrl);
    const safeCardError = params.cardErrorMessage ? this.escapeHtml(params.cardErrorMessage) : '';
    const cardFailureBlock = safeCardError
      ? `<div class="warning-box" style="margin-top: 12px;">
           <strong>Automatic Card Charge Declined:</strong> ${safeCardError}<br>
           Please update your default payment card or settle this renewal invoice manually below.
         </div>`
      : '';

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 0; }
    .email-container { max-width: 620px; margin: 24px auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; }
    .email-header { background: #dc2626; color: #ffffff; padding: 32px 24px; text-align: center; }
    .email-header h1 { margin: 0; font-size: 22px; font-weight: 700; }
    .email-header p { margin: 6px 0 0 0; opacity: 0.95; font-size: 14px; }
    .email-body { padding: 32px 24px; }
    .greeting { font-size: 16px; font-weight: 700; margin-bottom: 16px; }
    .warning-box { background: #fef2f2; border: 1.5px solid #f87171; border-radius: 8px; padding: 18px; margin: 18px 0; color: #991b1b; }
    .info-box { background: #f8fafc; border-radius: 8px; padding: 20px; margin: 20px 0; border: 1px solid #e2e8f0; }
    .info-row { display: flex; justify-content: space-between; margin-bottom: 10px; font-size: 14px; }
    .info-row:last-child { margin-bottom: 0; }
    .info-label { color: #64748b; font-weight: 500; }
    .info-value { font-weight: 700; color: #0f172a; }
    .btn-container { text-align: center; margin: 28px 0; }
    .pay-btn { display: inline-block; background: #dc2626; color: #ffffff !important; text-decoration: none; padding: 14px 36px; border-radius: 8px; font-weight: 700; font-size: 15px; box-shadow: 0 4px 14px rgba(220, 38, 38, 0.3); }
    .instructions-box { background: #f0fdf4; border: 1.5px solid #86efac; border-radius: 8px; padding: 20px; margin: 20px 0; }
    .instructions-title { font-weight: 700; color: #166534; font-size: 15px; margin-bottom: 10px; }
    .instructions-content { font-family: monospace; font-size: 13px; color: #14532d; white-space: pre-wrap; line-height: 1.6; }
    .email-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 24px; font-size: 12px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <div class="email-container">
    <div class="email-header">
      <h1>Subscription Expired &bull; Account Notice</h1>
      <p>${safeTenant} &bull; Invoice ${safeInvoice}</p>
    </div>
    <div class="email-body">
      <div class="greeting">Hello ${safeRecipient},</div>
      
      <div class="warning-box">
        <strong>Important Account Notice:</strong> Your subscription for the <strong>${safePlan}</strong> plan has expired. 
        Your workspace is currently in view-only mode pending renewal settlement.
      </div>
      ${cardFailureBlock}

      <p style="font-size: 14px; line-height: 1.6; color: #334155;">
        To restore immediate full access to all your project management, invoices, tax compliance, and team members, please settle the renewal invoice below:
      </p>

      <div class="info-box">
        <div class="info-row">
          <span class="info-label">Invoice Reference:</span>
          <span class="info-value">${safeInvoice}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Subscription Tier:</span>
          <span class="info-value">${safePlan}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Payment Due Date:</span>
          <span class="info-value">${safeDueDate}</span>
        </div>
        <div class="info-row" style="border-top: 1px solid #cbd5e1; padding-top: 10px; margin-top: 10px;">
          <span class="info-label" style="font-size: 16px; font-weight: 700;">Total Renewal Due:</span>
          <span class="info-value" style="font-size: 20px; color: #dc2626;">${safeAmount}</span>
        </div>
      </div>

      <div class="btn-container">
        <a href="${safePaymentUrl}" class="pay-btn" target="_blank">Pay Online & Reactivate Workspace Now &rarr;</a>
      </div>

      <div class="instructions-box">
        <div class="instructions-title">Official Payment Settlement Instructions</div>
        <div class="instructions-content">${safeInstructions}</div>
      </div>

      <p style="font-size: 13px; color: #64748b; line-height: 1.5; text-align: center;">
        Payment link: <a href="${safePaymentUrl}" style="color: #dc2626;">${safePaymentUrl}</a>
      </p>
    </div>
    <div class="email-footer">
      Free Style Code Technologies Ltd &bull; Automated Platform Subscription Engine<br>
      Protecting your business systems with continuous uptime and dedicated infrastructure.
    </div>
  </div>
</body>
</html>`;
  }
}

export const subscriptionBillingService = new SubscriptionBillingService();
export default subscriptionBillingService;
