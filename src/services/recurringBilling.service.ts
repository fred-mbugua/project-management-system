// ══════════════════════════════════════════════════════════════════════
// Recurring Billing & Automated Invoicing Engine
// Detects due maintenance schedules, generates real invoices, 
// advances cadences, and dispatches email with online payment links
// ══════════════════════════════════════════════════════════════════════

import { InvoiceModel } from '../models/invoice.model';
import { MaintenanceModel } from '../models/maintenance.model';
import { TenantModel } from '../models/tenant.model';
import { NotificationModel } from '../models/notification.model';
import { MaintenanceStatus, TaxType } from '../models/types';
import { pdfService } from './pdf.service';
import { emailService } from './email.service';
import { whatsappService } from './whatsapp.service';
import { SmsService } from './sms.service';
import appConfig from '../config/app';
import {
  calculateSingleChargeTax,
  normalizePricingMode,
} from '../utils/taxCalculator';
import { formatCurrency, normalizeCurrencyCode } from '../utils/currencies';
import {
  BillingCycleInfo,
  BillingCyclesResult,
  calculateNextDueDate as calculateNextDueDateUtil,
  calculateBillingCycles as calculateBillingCyclesUtil,
  formatCadenceLabel,
  formatUtcDisplayDate,
  parseCalendarDate,
} from '../utils/billingSchedule';
import logger from '../utils/logger';
import { JobQueue } from '../queue/jobQueue';

export { BillingCycleInfo };

const billingLogger = logger.child('RecurringBillingService');

export interface AutoBillingResult {
  schedulesChecked: number;
  invoicesGenerated: number;
  emailsSent: number;
  whatsappSent: number;
  remindersSent: number;
  errors: string[];
}

export class RecurringBillingService {
  // Scheduling lives in the background worker (src/workers/scheduler.ts):
  // runAutoBilling at 00:05 and runDueInvoiceReminders at 08:30 daily.

  /**
   * Calculate next due date from a given base date and frequency using UTC anchor-day calendar math
   */
  calculateNextDueDate(
    currentDate: Date,
    frequency: string,
    intervalMonths: number = 1,
    anchorDay?: number
  ): Date {
    return calculateNextDueDateUtil(currentDate, frequency, intervalMonths, anchorDay);
  }

  /**
   * Calculate all billing cycle dates from a start date, frequency, interval, and optional end date
   */
  calculateBillingCycles(
    startDate: Date,
    frequency: string,
    intervalMonths: number = 1,
    endDate?: Date | null,
    referenceDate: Date = new Date(),
    maxFutureCycles: number = 6
  ): BillingCyclesResult {
    return calculateBillingCyclesUtil(
      startDate,
      frequency,
      intervalMonths,
      endDate,
      referenceDate,
      maxFutureCycles
    );
  }

  /**
   * Generate next sequential invoice number for a tenant
   */
  private async getNextInvoiceNumber(tenantId: string, prefix: string = 'INV'): Promise<string> {
    const year = new Date().getFullYear();
    const count = await InvoiceModel.countByTenant(tenantId);
    const num = count + 1;
    return `${prefix}-${year}-${String(num).padStart(4, '0')}`;
  }

  /**
   * Run auto-billing scan across all or specific tenant
   */
  async runAutoBilling(specificTenantId?: string): Promise<AutoBillingResult> {
    const result: AutoBillingResult = {
      schedulesChecked: 0,
      invoicesGenerated: 0,
      emailsSent: 0,
      whatsappSent: 0,
      remindersSent: 0,
      errors: [],
    };

    try {
      const schedules = await MaintenanceModel.findDueAutoInvoiceSchedules(specificTenantId);
      result.schedulesChecked = schedules.length;

      billingLogger.info(`Found ${schedules.length} recurring schedules due for automated invoicing`);

      const baseUrl = process.env.APP_URL || 'http://localhost:3000';

      for (const schedule of schedules) {
        try {
          const invoiceNumber = await this.getNextInvoiceNumber(
            schedule.tenant_id,
            schedule.tenant_invoice_prefix || 'INV'
          );

          const chargeAmount = parseFloat(String(schedule.charge_amount)) || 0;
          const scheduleTaxType = (schedule.tax_type || TaxType.VAT_16) as TaxType;
          const schedulePricingMode = normalizePricingMode(schedule.pricing_mode);
          const scheduleTaxRate =
            schedule.tax_rate != null ? parseFloat(String(schedule.tax_rate)) : undefined;
          const taxCalc = calculateSingleChargeTax(
            chargeAmount,
            scheduleTaxType,
            schedulePricingMode,
            scheduleTaxRate
          );
          const subtotal = taxCalc.subtotal;
          const taxAmount = taxCalc.taxAmount;
          const totalAmount = taxCalc.totalAmount;
          const taxRate = taxCalc.taxRate;

          const dueDate = new Date();
          dueDate.setDate(dueDate.getDate() + (schedule.notify_days_before || 14));

          const createdInvoice = await InvoiceModel.createRecurringInvoiceRow({
            tenantId: schedule.tenant_id,
            clientId: schedule.client_id,
            projectId: schedule.project_id || null,
            recurringScheduleId: schedule.id,
            invoiceNumber,
            title: schedule.title,
            dueDate,
            subtotal,
            taxAmount,
            totalAmount,
            notes: schedule.notes || `Recurring maintenance contract retainer (${schedule.frequency}).`,
            terms: 'Payment is due upon receipt. M-Pesa and Card payments accepted.',
            template: schedule.tenant_invoice_template || 'modern',
            tenantKraPin: schedule.tenant_kra_pin || 'P000000000X',
            clientKraPin: schedule.client_kra_pin || null,
            taxType: taxCalc.taxType,
            pricingMode: taxCalc.pricingMode,
            includeVat: taxCalc.taxType === TaxType.VAT_16,
            currency: normalizeCurrencyCode(schedule.tenant_default_currency),
          });

          await InvoiceModel.addItem(createdInvoice.id, {
            description: schedule.title,
            quantity: 1,
            unitPrice: chargeAmount,
            discountPercent: 0,
            taxType: taxCalc.taxType,
            taxRate,
            lineTotal: totalAmount,
            lineTax: taxAmount,
            sortOrder: 1,
          });

          const anchorDate = parseCalendarDate(schedule.startdate || schedule.startDate);
          const nextDueDate = this.calculateNextDueDate(
            new Date(schedule.next_due_date),
            schedule.frequency,
            schedule.interval_months || 1,
            anchorDate ? anchorDate.getUTCDate() : undefined
          );

          await MaintenanceModel.recordGeneratedInvoice(schedule.id, createdInvoice.id, nextDueDate);

          const contractEndDate = schedule.end_date ? parseCalendarDate(schedule.end_date) : null;
          if (contractEndDate && nextDueDate.getTime() > contractEndDate.getTime()) {
            await MaintenanceModel.updateStatus(
              schedule.id,
              schedule.tenant_id,
              MaintenanceStatus.COMPLETED
            );
          }

          result.invoicesGenerated++;

          const delivery = await this.dispatchInvoiceNotifications({
            schedule,
            createdInvoice,
            invoiceNumber,
            dueDate,
            chargeAmount,
            subtotal,
            taxAmount,
            totalAmount,
            taxCalc,
            baseUrl,
          });
          if (delivery.emailSent) result.emailsSent++;
          if (delivery.whatsappSent) result.whatsappSent++;

          JobQueue.dispatch('notify.recurringInvoiceSent', {
            tenantId: schedule.tenant_id,
            invoiceId: createdInvoice.id,
            invoiceNumber,
            clientName: schedule.client_name,
            totalAmount,
            currency: createdInvoice.currency || schedule.tenant_default_currency,
            dueDate: new Date(dueDate).toISOString(),
            emailSent: delivery.emailSent,
            whatsappSent: delivery.whatsappSent,
          });

          billingLogger.info(`Successfully generated recurring invoice ${invoiceNumber} for ${schedule.client_name}`);
        } catch (itemErr: any) {
          const msg = `Schedule ${schedule.id} (${schedule.title}) failed: ${itemErr?.message}`;
          billingLogger.error(msg);
          result.errors.push(msg);
        }
      }
    } catch (err: any) {
      billingLogger.error('runAutoBilling overall failure', { error: err?.message });
      result.errors.push(err?.message);
    }

    // Also process any due automated invoices needing payment reminders
    try {
      const rem = await this.runDueInvoiceReminders(specificTenantId);
      result.remindersSent = rem.remindersSent;
      result.emailsSent += rem.emailsSent;
      result.whatsappSent += rem.whatsappSent;
    } catch (remErr: any) {
      billingLogger.warn('Due invoice reminder sweep encountered an error', { error: remErr?.message });
    }

    return result;
  }

  /**
   * Dispatch Email (with PDF) & WhatsApp payment link notifications for a newly generated recurring invoice.
   */
  private async dispatchInvoiceNotifications(params: {
    schedule: any;
    createdInvoice: any;
    invoiceNumber: string;
    dueDate: Date;
    chargeAmount: number;
    subtotal: number;
    taxAmount: number;
    totalAmount: number;
    taxCalc: any;
    baseUrl: string;
  }): Promise<{ emailSent: boolean; whatsappSent: boolean }> {
    const {
      schedule,
      createdInvoice,
      invoiceNumber,
      dueDate,
      chargeAmount,
      subtotal,
      taxAmount,
      totalAmount,
      taxCalc,
      baseUrl,
    } = params;

    let emailSent = false;
    let whatsappSent = false;

    const paymentUrl = `${baseUrl.replace(/\/$/, '')}/pay/${createdInvoice.public_token}`;
    const dueDateFormatted = new Date(dueDate).toLocaleDateString('en-KE', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    const invoiceCurrency = normalizeCurrencyCode(createdInvoice.currency || schedule.tenant_default_currency);
    const totalAmountFormatted = formatCurrency(totalAmount, invoiceCurrency);

    const tenant = await TenantModel.findById(schedule.tenant_id);
    const isPlatformEmail = tenant?.emailProviderMode !== 'TENANT_CUSTOM';

    // 1. Automated Email (Dual-Mode: Platform SMTP with quota vs Tenant Custom SMTP)
    if (schedule.auto_send_email !== false && schedule.client_email) {
      try {
        let displayFields: any = {};
        if (schedule.tenant_display_fields) {
          try {
            displayFields =
              typeof schedule.tenant_display_fields === 'string'
                ? JSON.parse(schedule.tenant_display_fields)
                : schedule.tenant_display_fields;
          } catch {}
        }

        const pdfBuffer = await pdfService.generateDocumentPdfBuffer({
          type: 'invoice',
          documentNumber: invoiceNumber,
          title: schedule.title,
          status: 'SENT',
          issueDate: createdInvoice.issue_date,
          dueDateOrValidUntil: createdInvoice.due_date,
          dueDateLabel: 'Due Date',
          notes: createdInvoice.notes,
          terms: createdInvoice.terms,
          template: schedule.tenant_invoice_template || 'modern',
          customColor: schedule.tenant_primary_color || '#4F46E5',
          displayFields,
          includeVat: taxCalc.taxType === TaxType.VAT_16,
          taxType: taxCalc.taxType,
          pricingMode: taxCalc.pricingMode,
          subtotal,
          taxAmount,
          totalAmount,
          balanceDue: totalAmount,
          currency: invoiceCurrency,
          tenant: {
            name: schedule.tenant_name,
            email: schedule.tenant_email,
            phone: schedule.tenant_phone,
            address: schedule.tenant_address,
            city: schedule.tenant_city,
            kraPin: schedule.tenant_kra_pin,
            logoUrl: schedule.tenant_logo_url,
            primaryColor: schedule.tenant_primary_color,
            bankDetails: schedule.tenant_bank_details,
            paymentOptions: schedule.tenant_payment_options,
            darajaShortcode: schedule.tenant_daraja_shortcode,
            darajaShortcodeType: schedule.tenant_daraja_shortcode_type,
          },
          client: {
            name: schedule.client_name,
            email: schedule.client_email,
            phone: schedule.client_phone,
            address: schedule.client_address,
            city: schedule.client_city,
            kraPin: schedule.client_kra_pin,
          },
          project: schedule.project_name
            ? { name: schedule.project_name, code: schedule.project_code }
            : null,
          items: [
            {
              description: schedule.title,
              quantity: 1,
              unitPrice: chargeAmount,
              lineTax: taxAmount,
              lineTotal: totalAmount,
            },
          ],
        });

        const emailHtml = emailService.generateInvoiceEmailHtml({
          tenantName: schedule.tenant_name,
          clientName: schedule.client_name,
          invoiceNumber,
          totalAmountFormatted,
          dueDateFormatted,
          paymentUrl,
          isPlatformManaged: isPlatformEmail,
          platformName: appConfig.appName,
        });

        const emailRes = await emailService.sendTenantEmail({
          tenantId: schedule.tenant_id,
          eventType: 'RECURRING_INVOICE',
          entityType: 'INVOICE',
          entityId: createdInvoice.id,
          to: schedule.client_email,
          fromName: schedule.tenant_name,
          replyTo: schedule.tenant_email,
          subject: `Invoice ${invoiceNumber} from ${schedule.tenant_name} (${totalAmountFormatted})`,
          html: emailHtml,
          attachments: [
            {
              filename: `Invoice-${invoiceNumber}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf',
            },
          ],
        });

        if (emailRes.sent) emailSent = true;
      } catch (mailErr: any) {
        billingLogger.warn('Could not dispatch recurring invoice email', {
          invoiceNumber,
          clientEmail: schedule.client_email,
          error: mailErr?.message,
        });
      }
    }

    // 2. Automated WhatsApp Payment Reminder (Dual-Mode: Platform API with quota vs Tenant Custom API)
    if (
      schedule.auto_send_whatsapp !== false &&
      tenant?.whatsappEnabled &&
      tenant?.whatsappAutoInvoiceReminders !== false &&
      schedule.client_phone
    ) {
      try {
        const waRes = await whatsappService.sendInvoiceReminder({
          tenantId: schedule.tenant_id,
          tenantName: schedule.tenant_name,
          clientName: schedule.client_name,
          clientPhone: schedule.client_phone,
          invoiceId: createdInvoice.id,
          invoiceNumber,
          amountFormatted: totalAmountFormatted,
          dueDateFormatted,
          paymentUrl,
          eventType: 'RECURRING_INVOICE',
        });
        if (waRes.sent) whatsappSent = true;
      } catch (waErr: any) {
        billingLogger.warn('Could not dispatch recurring invoice WhatsApp message', {
          invoiceNumber,
          error: waErr?.message,
        });
      }
    }

    // 3. Automated SMS payment link (queued; tenant's own gateway or paid platform SMS)
    if (schedule.client_phone) {
      await SmsService.queueAutomaticInvoiceSms({
        tenantId: schedule.tenant_id,
        tenantName: schedule.tenant_name,
        clientName: schedule.client_name,
        clientPhone: schedule.client_phone,
        invoiceId: createdInvoice.id,
        invoiceNumber,
        amountFormatted: totalAmountFormatted,
        dueDateFormatted,
        paymentUrl,
        eventType: 'RECURRING_INVOICE',
      }).catch((smsErr: any) =>
        billingLogger.warn('Could not queue recurring invoice SMS', { invoiceNumber, error: smsErr?.message })
      );
    }

    return { emailSent, whatsappSent };
  }

  /**
   * Sweep due / overdue automated recurring invoices and dispatch Email + WhatsApp payment reminders.
   */
  async runDueInvoiceReminders(specificTenantId?: string): Promise<{
    checked: number;
    remindersSent: number;
    emailsSent: number;
    whatsappSent: number;
  }> {
    const summary = { checked: 0, remindersSent: 0, emailsSent: 0, whatsappSent: 0 };
    const dueInvoices = await NotificationModel.findDueAutomatedInvoicesForReminder(specificTenantId);
    summary.checked = dueInvoices.length;
    const baseUrl = (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');

    for (const inv of dueInvoices) {
      const paymentUrl = `${baseUrl}/pay/${inv.public_token}`;
      const amountNum = parseFloat(String(inv.balance_due || inv.total_amount || 0));
      const amountFormatted = formatCurrency(amountNum, inv.currency);
      const dueDateFormatted = new Date(inv.due_date).toLocaleDateString('en-KE', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });

      let dispatchedAny = false;

      if (inv.auto_send_email !== false && inv.client_email) {
        const tenant = await TenantModel.findById(inv.tenant_id);
        const isPlatformEmail = tenant?.emailProviderMode !== 'TENANT_CUSTOM';
        const html = emailService.generateInvoiceEmailHtml({
          tenantName: inv.tenant_name,
          clientName: inv.client_name,
          invoiceNumber: inv.invoice_number,
          totalAmountFormatted: amountFormatted,
          dueDateFormatted,
          paymentUrl,
          isPlatformManaged: isPlatformEmail,
          platformName: appConfig.appName,
          isReminder: true,
        });

        const emailRes = await emailService.sendTenantEmail({
          tenantId: inv.tenant_id,
          eventType: 'INVOICE_REMINDER',
          entityType: 'INVOICE',
          entityId: inv.id,
          to: inv.client_email,
          fromName: inv.tenant_name,
          replyTo: inv.tenant_email,
          subject: `Payment Reminder: Invoice ${inv.invoice_number} from ${inv.tenant_name} (${amountFormatted})`,
          html,
        });
        if (emailRes.sent) {
          summary.emailsSent++;
          dispatchedAny = true;
        }
      }

      if (
        inv.auto_send_whatsapp !== false &&
        inv.whatsapp_enabled &&
        inv.whatsapp_auto_invoice_reminders !== false &&
        inv.client_phone
      ) {
        const waRes = await whatsappService.sendInvoiceReminder({
          tenantId: inv.tenant_id,
          tenantName: inv.tenant_name,
          clientName: inv.client_name,
          clientPhone: inv.client_phone,
          invoiceId: inv.id,
          invoiceNumber: inv.invoice_number,
          amountFormatted,
          dueDateFormatted,
          paymentUrl,
          eventType: 'INVOICE_REMINDER',
          isOverdue: true,
        });
        if (waRes.sent) {
          summary.whatsappSent++;
          dispatchedAny = true;
        }
      }

      const smsQueued = await SmsService.queueAutomaticInvoiceSms({
        tenantId: inv.tenant_id,
        tenantName: inv.tenant_name,
        clientName: inv.client_name,
        clientPhone: inv.client_phone,
        invoiceId: inv.id,
        invoiceNumber: inv.invoice_number,
        amountFormatted,
        dueDateFormatted,
        paymentUrl,
        eventType: 'INVOICE_REMINDER',
        isOverdue: true,
      }).catch(() => false);
      if (smsQueued) dispatchedAny = true;

      if (dispatchedAny) {
        await NotificationModel.markInvoiceReminderSent(inv.id);
        summary.remindersSent++;
      }
    }

    return summary;
  }

  /**
   * Manually trigger immediate invoice generation for a specific maintenance schedule
   */
  async generateSingleInvoice(scheduleId: string, tenantId?: string): Promise<{
    success: boolean;
    invoiceId?: string;
    invoiceNumber?: string;
    publicToken?: string;
    totalAmount?: number;
    emailSent?: boolean;
    whatsappSent?: boolean;
    error?: string;
  }> {
    try {
      const schedule = await MaintenanceModel.findScheduleWithBillingDetails(scheduleId, tenantId);

      if (!schedule) {
        return { success: false, error: 'Maintenance schedule not found' };
      }

      const invoiceNumber = await this.getNextInvoiceNumber(
        schedule.tenant_id,
        schedule.tenant_invoice_prefix || 'INV'
      );

      const chargeAmount = parseFloat(String(schedule.charge_amount)) || 0;
      const scheduleTaxType = (schedule.tax_type || TaxType.VAT_16) as TaxType;
      const schedulePricingMode = normalizePricingMode(schedule.pricing_mode);
      const scheduleTaxRate =
        schedule.tax_rate != null ? parseFloat(String(schedule.tax_rate)) : undefined;
      const taxCalc = calculateSingleChargeTax(
        chargeAmount,
        scheduleTaxType,
        schedulePricingMode,
        scheduleTaxRate
      );
      const subtotal = taxCalc.subtotal;
      const taxAmount = taxCalc.taxAmount;
      const totalAmount = taxCalc.totalAmount;
      const taxRate = taxCalc.taxRate;

      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + (schedule.notify_days_before || 14));

      const createdInvoice = await InvoiceModel.createRecurringInvoiceRow({
        tenantId: schedule.tenant_id,
        clientId: schedule.client_id,
        projectId: schedule.project_id || null,
        recurringScheduleId: schedule.id,
        invoiceNumber,
        title: schedule.title,
        dueDate,
        subtotal,
        taxAmount,
        totalAmount,
        notes: schedule.notes || `Recurring maintenance contract retainer (${schedule.frequency}).`,
        terms: 'Payment is due upon receipt. M-Pesa and Card payments accepted.',
        template: schedule.tenant_invoice_template || 'modern',
        tenantKraPin: schedule.tenant_kra_pin || 'P000000000X',
        clientKraPin: schedule.client_kra_pin || null,
        taxType: taxCalc.taxType,
        pricingMode: taxCalc.pricingMode,
        includeVat: taxCalc.taxType === TaxType.VAT_16,
        currency: normalizeCurrencyCode(schedule.tenant_default_currency),
      });

      await InvoiceModel.addItem(createdInvoice.id, {
        description: schedule.title,
        quantity: 1,
        unitPrice: chargeAmount,
        discountPercent: 0,
        taxType: taxCalc.taxType,
        taxRate,
        lineTotal: totalAmount,
        lineTax: taxAmount,
        sortOrder: 1,
      });

      const anchorDate = parseCalendarDate(schedule.startdate || schedule.startDate);
      const nextDueDate = this.calculateNextDueDate(
        new Date(schedule.next_due_date || new Date()),
        schedule.frequency,
        schedule.interval_months || 1,
        anchorDate ? anchorDate.getUTCDate() : undefined
      );

      await MaintenanceModel.recordGeneratedInvoice(schedule.id, createdInvoice.id, nextDueDate);

      const contractEndDate = schedule.end_date ? parseCalendarDate(schedule.end_date) : null;
      if (contractEndDate && nextDueDate.getTime() > contractEndDate.getTime()) {
        await MaintenanceModel.updateStatus(
          schedule.id,
          schedule.tenant_id,
          MaintenanceStatus.COMPLETED
        );
      }

      let emailSent = false;
      let whatsappSent = false;
      const baseUrl = process.env.APP_URL || 'http://localhost:3000';

      const delivery = await this.dispatchInvoiceNotifications({
        schedule,
        createdInvoice,
        invoiceNumber,
        dueDate,
        chargeAmount,
        subtotal,
        taxAmount,
        totalAmount,
        taxCalc,
        baseUrl,
      });
      emailSent = delivery.emailSent;
      whatsappSent = delivery.whatsappSent;

      JobQueue.dispatch('notify.recurringInvoiceSent', {
        tenantId: schedule.tenant_id,
        invoiceId: createdInvoice.id,
        invoiceNumber,
        clientName: schedule.client_name,
        totalAmount,
        currency: createdInvoice.currency || schedule.tenant_default_currency,
        dueDate: new Date(dueDate).toISOString(),
        emailSent,
        whatsappSent,
      });

      return {
        success: true,
        invoiceId: createdInvoice.id,
        invoiceNumber,
        publicToken: createdInvoice.public_token,
        totalAmount,
        emailSent,
        whatsappSent,
      };
    } catch (err: any) {
      billingLogger.error('generateSingleInvoice error', { scheduleId, error: err?.message });
      return { success: false, error: err?.message };
    }
  }

  /**
   * Generate sequential invoices for accrued billing intervals between startDate and today
   */
  async generateAccruedInvoices(
    scheduleId: string,
    tenantId: string,
    cyclesToGenerate?: BillingCycleInfo[]
  ): Promise<{
    generatedCount: number;
    invoices: any[];
    latestInvoiceId: string | null;
  }> {
    const generatedInvoices: any[] = [];

    try {
      const schedule = await MaintenanceModel.findScheduleWithBillingDetails(scheduleId, tenantId);
      if (!schedule) {
        return { generatedCount: 0, invoices: [], latestInvoiceId: null };
      }

      let cycles = cyclesToGenerate;
      if (!cycles || cycles.length === 0) {
        const calc = this.calculateBillingCycles(
          new Date(schedule.startdate || schedule.startDate),
          schedule.frequency,
          schedule.interval_months,
          schedule.end_date ? new Date(schedule.end_date) : null
        );
        cycles = calc.elapsedCycles;
      }

      if (!cycles || cycles.length === 0) {
        return { generatedCount: 0, invoices: [], latestInvoiceId: null };
      }

      const chargeAmount = parseFloat(String(schedule.charge_amount)) || 0;
      const scheduleTaxType = (schedule.tax_type || TaxType.VAT_16) as TaxType;
      const schedulePricingMode = normalizePricingMode(schedule.pricing_mode);
      const scheduleTaxRate =
        schedule.tax_rate != null ? parseFloat(String(schedule.tax_rate)) : undefined;
      const taxCalc = calculateSingleChargeTax(
        chargeAmount,
        scheduleTaxType,
        schedulePricingMode,
        scheduleTaxRate
      );
      const subtotal = taxCalc.subtotal;
      const taxAmount = taxCalc.taxAmount;
      const totalAmount = taxCalc.totalAmount;
      const taxRate = taxCalc.taxRate;
      let latestInvoiceId: string | null = null;

      for (const cycle of cycles) {
        const invoiceNumber = await this.getNextInvoiceNumber(
          schedule.tenant_id,
          schedule.tenant_invoice_prefix || 'INV'
        );

        const cadenceText = formatCadenceLabel(schedule.frequency, schedule.interval_months || 1);
        const periodStr = `${formatUtcDisplayDate(cycle.periodStart)} - ${formatUtcDisplayDate(cycle.periodEnd)}`;
        const invoiceTitle = `${schedule.title} (${periodStr})`;
        const invoiceNotes = schedule.notes
          ? `${schedule.notes}\nBilling Period: ${periodStr} (${cadenceText}).`
          : `Recurring maintenance retainer for period: ${periodStr} (${cadenceText}).`;

        const createdInvoice = await InvoiceModel.createRecurringInvoiceRow({
          tenantId: schedule.tenant_id,
          clientId: schedule.client_id,
          projectId: schedule.project_id || null,
          recurringScheduleId: schedule.id,
          invoiceNumber,
          title: invoiceTitle,
          issueDate: cycle.dueDate,
          dueDate: cycle.dueDate,
          subtotal,
          taxAmount,
          totalAmount,
          notes: invoiceNotes,
          terms: 'Payment is due upon receipt. M-Pesa and Card payments accepted.',
          template: schedule.tenant_invoice_template || 'modern',
          tenantKraPin: schedule.tenant_kra_pin || 'P000000000X',
          clientKraPin: schedule.client_kra_pin || null,
          taxType: taxCalc.taxType,
          pricingMode: taxCalc.pricingMode,
          includeVat: taxCalc.taxType === TaxType.VAT_16,
          currency: normalizeCurrencyCode(schedule.tenant_default_currency),
        });

        latestInvoiceId = createdInvoice.id;

        await InvoiceModel.addItem(createdInvoice.id, {
          description: invoiceTitle,
          quantity: 1,
          unitPrice: chargeAmount,
          discountPercent: 0,
          taxType: taxCalc.taxType,
          taxRate,
          lineTotal: totalAmount,
          lineTax: taxAmount,
          sortOrder: 1,
        });

        generatedInvoices.push(createdInvoice);
      }

      if (latestInvoiceId) {
        await MaintenanceModel.recordGeneratedInvoice(schedule.id, latestInvoiceId);
      }

      billingLogger.info(`Generated ${generatedInvoices.length} accrued past invoices for schedule ${schedule.id}`);
      return {
        generatedCount: generatedInvoices.length,
        invoices: generatedInvoices,
        latestInvoiceId,
      };
    } catch (err: any) {
      billingLogger.error('generateAccruedInvoices error', { scheduleId, error: err?.message });
      return { generatedCount: 0, invoices: [], latestInvoiceId: null };
    }
  }
}

export const recurringBillingService = new RecurringBillingService();
export default recurringBillingService;
