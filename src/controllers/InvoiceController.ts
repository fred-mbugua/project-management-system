// ══════════════════════════════════════════════════════════════════════
// Invoice Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction, TaxPricingMode } from '../models/types';
import { InvoiceService } from '../services/invoice.service';
import { SmsService } from '../services/sms.service';
import { EtimsService } from '../services/etims.service';
import { buildEtimsBlock, isTaxEinvoicingActive } from '../utils/taxEinvoicing';
import { isDocumentLocked, shouldRequireDocPayment } from '../services/docUnlock.service';
import {
  isPlatformC2bConfigured,
  getEffectivePlatformC2bShortcode,
  getEffectivePlatformC2bShortcodeType,
} from '../services/platformMpesaC2b.service';
import pdfService from '../services/pdf.service';
import ActionLogService from '../services/actionLog.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import {
  formatKES,
  getTenantDefaultTaxType,
  resolveDocumentTaxMeta,
  TAX_CLASSIFICATION_OPTIONS,
} from '../utils/taxCalculator';
import {
  formatCurrency,
  normalizeCurrencyCode,
  POPULAR_CURRENCIES,
  OTHER_WORLD_CURRENCIES,
} from '../utils/currencies';
import { normalizeReceiptChannel, normalizeReceiptFields } from '../services/receipt.service';
import logger from '../utils/logger';

const invoiceLogger = logger.child('InvoiceController');

export class InvoiceController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 10);
      const { rows, total } = await InvoiceService.listInvoices({
        user: req.user,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        status: params.status || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(total, params, req);

      res.render('pages/invoices/index', {
        title: 'Invoices',
        invoices: rows,
        pagination,
        filters: params,
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      invoiceLogger.error('Failed to list invoices', { error: String(error) });
      next(error);
    }
  };

  showNew = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) && (req as any).payPerDocEnabled === false) {
        req.flash('warning', 'Your subscription is inactive. Please renew your subscription to create new invoices.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const data = await InvoiceService.getNewFormData({
        user: req.user,
        tenantId: req.tenantId,
        invoicePrefix: req.tenant?.invoicePrefix,
      });

      res.render('pages/invoices/new', {
        title: 'Create invoice',
        clients: data.clients,
        projects: data.projects,
        invoiceNumber: data.invoiceNumber,
        tenantVatRegistered: req.tenant?.vatRegistered !== false,
        tenantDefaultCurrency: req.tenant?.defaultCurrency || null,
        popularCurrencies: POPULAR_CURRENCIES,
        otherWorldCurrencies: OTHER_WORLD_CURRENCIES,
        formatCurrency,
        defaultTaxType: getTenantDefaultTaxType(req.tenant),
        defaultPricingMode: TaxPricingMode.EXCLUSIVE,
        taxClassificationOptions: TAX_CLASSIFICATION_OPTIONS,
        preselectedProjectId: typeof req.query.projectId === 'string' ? req.query.projectId : '',
      });
    } catch (error) {
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) && (req as any).payPerDocEnabled === false) {
        req.flash('warning', 'Your subscription is inactive. Please renew your subscription to create new invoices.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const tenantId = req.tenantId;
      if (!tenantId) {
        res.redirect('/auth/login');
        return;
      }

      const outcome = await InvoiceService.createInvoice({
        user: req.user,
        tenantId,
        tenantKraPin: req.tenant?.kraPin,
        invoicePrefix: req.tenant?.invoicePrefix,
        tenantDefaultCurrency: req.tenant?.defaultCurrency || null,
        requiresDocPayment: shouldRequireDocPayment(req),
        body: req.body || {},
      });

      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect('/invoices/new');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: 'INVOICE',
        entityId: outcome.invoice.id,
        description: `Created invoice ${outcome.invoice.invoiceNumber} for ${formatCurrency(outcome.grandTotal, outcome.currency)}`,
        metadata: {
          invoiceNumber: outcome.invoice.invoiceNumber,
          clientId: outcome.resolvedRecipient.clientId,
          recipientName: outcome.resolvedRecipient.recipientName,
          projectId: outcome.projectId,
          totalAmount: outcome.grandTotal,
          currency: outcome.currency,
          requiresDocPayment: outcome.requiresDocPayment,
        },
      });

      if (outcome.requiresDocPayment && outcome.docPaymentAmount) {
        req.flash(
          'info',
          `Invoice ${outcome.invoice.invoiceNumber} drafted! Pay KES ${outcome.docPaymentAmount} via M-Pesa to unlock PDF download, printing, and client sharing.`
        );
        res.redirect(`/invoices/${outcome.invoice.id}?unlock=1`);
        return;
      }

      req.flash('success', `Invoice ${outcome.invoice.invoiceNumber} created successfully.`);
      res.redirect(`/invoices/${outcome.invoice.id}`);
    } catch (error) {
      invoiceLogger.error('Failed to create invoice', { error: String(error) });
      next(error);
    }
  };

  show = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await InvoiceService.getInvoiceDetail({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId: String(req.params.id),
        includePayments: true,
        includePdfBranding: true,
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if (outcome.status === 'FORBIDDEN') {
        req.flash('error', 'You do not have permission to view this invoice.');
        res.redirect('/invoices');
        return;
      }

      const { invoice, items, payments, platformSettings, notificationQuota } = outcome;
      const docLocked = isDocumentLocked(invoice, req);
      const docUnlockPrice = Math.max(1, Math.round(platformSettings.payPerInvoicePrice || 10));

      const etims = await buildEtimsBlock(invoice);
      const smsStatus = await SmsService.getTenantSmsStatus(invoice.tenant_id).catch(() => null);
      res.render('pages/invoices/show', {
        title: `Invoice ${invoice.invoice_number}`,
        invoice,
        etims,
        smsStatus,
        etimsActive: isTaxEinvoicingActive(invoice),
        items,
        payments,
        notificationQuota,
        taxMeta: resolveDocumentTaxMeta(invoice),
        taxClassificationOptions: TAX_CLASSIFICATION_OPTIONS,
        isDocLocked: docLocked,
        docUnlockPrice,
        autoOpenUnlock: req.query.unlock === '1' && docLocked,
        platformMpesa: {
          environment: platformSettings.mpesaEnvironment,
          shortcode: getEffectivePlatformC2bShortcode(platformSettings) || platformSettings.mpesaShortcode,
          shortcodeType: getEffectivePlatformC2bShortcodeType(platformSettings),
          manualPesaEnabled: isPlatformC2bConfigured(platformSettings),
          platformC2bEnabled: isPlatformC2bConfigured(platformSettings),
        },
        receiptSettings: {
          fields: normalizeReceiptFields(invoice.tenant_receipt_fields || req.tenant?.receiptFields),
          autoSendPaymentReceipt:
            invoice.tenant_auto_send_payment_receipt !== undefined && invoice.tenant_auto_send_payment_receipt !== null
              ? Boolean(invoice.tenant_auto_send_payment_receipt)
              : req.tenant?.autoSendPaymentReceipt !== false,
          autoSendFinalReceipt:
            invoice.tenant_auto_send_final_receipt !== undefined && invoice.tenant_auto_send_final_receipt !== null
              ? Boolean(invoice.tenant_auto_send_final_receipt)
              : req.tenant?.autoSendFinalReceipt !== false,
          autoReceiptChannel: normalizeReceiptChannel(
            invoice.tenant_auto_receipt_channel || req.tenant?.autoReceiptChannel || 'EMAIL'
          ),
        },
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      invoiceLogger.error('Failed to show invoice', { error: String(error) });
      next(error);
    }
  };

  downloadPdf = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);

      const outcome = await InvoiceService.getInvoiceDetail({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        includePdfBranding: true,
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if (outcome.status === 'FORBIDDEN') {
        req.flash('error', 'You do not have permission to download this invoice.');
        res.redirect('/invoices');
        return;
      }

      if (isDocumentLocked(outcome.invoice, req)) {
        req.flash(
          'warning',
          `Please pay KES ${outcome.platformSettings.payPerInvoicePrice} via M-Pesa to unlock PDF download for Invoice ${outcome.invoice.invoice_number}.`
        );
        res.redirect(`/invoices/${invoiceId}?unlock=1`);
        return;
      }

      const isPaidSingleDoc = Boolean(
        outcome.invoice.requires_doc_payment && outcome.invoice.doc_payment_status === 'PAID'
      );
      if (
        ((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) &&
        !isPaidSingleDoc
      ) {
        req.flash(
          'warning',
          'Your subscription has expired. Renew your plan to download archived workspace invoices, or generate a new single pay-per-document invoice.'
        );
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const payload = await InvoiceService.buildPdfPayload(
        outcome.invoice,
        outcome.items,
        req.query.template as string | undefined,
        req.query.color as string | undefined
      );
      await pdfService.generateDocumentPdf(payload, res);
    } catch (error) {
      invoiceLogger.error('Failed to generate invoice PDF', { error: String(error) });
      next(error);
    }
  };

  customize = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      await InvoiceService.customizeInvoice({
        invoiceId,
        tenantId: req.tenantId,
        isSuper: req.user?.role === 'SUPER_ADMIN',
        body: req.body || {},
      });

      if (req.xhr || req.headers.accept?.includes('application/json')) {
        res.json({ success: true, message: 'Invoice customized successfully' });
        return;
      }

      req.flash('success', 'Invoice customized successfully.');
      res.redirect(req.header('Referer') || `/invoices/${invoiceId}`);
    } catch (error) {
      invoiceLogger.error('Failed to customize invoice', { error: String(error) });
      next(error);
    }
  };

  toggleVat = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const result = await InvoiceService.toggleVat(
        invoiceId,
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN',
        req.body || {},
        Boolean((req as any).isSubscriptionRestricted)
      );

      if (!result) {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if ('subscriptionRestricted' in result && result.subscriptionRestricted) {
        req.flash('warning', 'Your subscription has expired. Please renew to modify existing workspace invoices.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'INVOICE',
        entityId: invoiceId,
        description: `Updated tax settings to ${result.taxMeta.classificationLabel} on invoice ${result.invoice.invoice_number}`,
        metadata: {
          newIncludeVat: result.newIncludeVat,
          newTaxType: result.newTaxType,
          newPricingMode: result.newPricingMode,
          newTotalAmount: result.newTotalAmount,
          newTotalTax: result.newTotalTax,
        },
      });

      req.flash(
        'success',
        `Invoice tax updated: ${result.taxMeta.classificationLabel}.`
      );
      res.redirect(`/invoices/${invoiceId}`);
    } catch (error) {
      invoiceLogger.error('Failed to update invoice tax', { error: String(error) });
      next(error);
    }
  };

  updateStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const outcome = await InvoiceService.updateStatus({
        invoiceId,
        tenantId: req.tenantId,
        isSuper: req.user?.role === 'SUPER_ADMIN',
        status: req.body?.status,
        body: req.body || {},
      });

      if (outcome.status === 'MISSING_STATUS') {
        req.flash('error', 'Status is required.');
        res.redirect(`/invoices/${invoiceId}`);
        return;
      }
      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'INVOICE',
        entityId: invoiceId,
        description: `Updated invoice ${outcome.invoice.invoice_number} status to ${outcome.newStatus}`,
        metadata: {
          status: outcome.newStatus,
          previousStatus: outcome.invoice.status,
          finalReceiptQueued: Boolean(outcome.receiptDispatch?.queued),
        },
      });

      const receiptNote = outcome.receiptDispatch?.queued
        ? ' The final payment receipt is being sent to the client.'
        : '';
      req.flash('success', `Invoice status updated to ${outcome.newStatus}.${receiptNote}`);
      res.redirect(`/invoices/${invoiceId}`);
    } catch (error) {
      invoiceLogger.error('Failed to update invoice status', { error: String(error) });
      next(error);
    }
  };

  recordManualPayment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      if ((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) {
        req.flash('warning', 'Your subscription has expired. Renew your plan to record workspace payments.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const outcome = await InvoiceService.recordManualPayment({
        invoiceId,
        tenantId: req.tenantId,
        isSuper: req.user?.role === 'SUPER_ADMIN',
        userId: req.user?.id,
        body: req.body || {},
        file: req.file,
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect(`/invoices/${invoiceId}`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.PAYMENT,
        entityType: 'PAYMENT',
        entityId: invoiceId,
        description: `Recorded manual payment of ${formatCurrency(outcome.paymentAmount, outcome.currency)} for invoice ${outcome.invoice.invoice_number}`,
        metadata: {
          paymentId: outcome.paymentId,
          paymentAmount: outcome.paymentAmount,
          currency: outcome.currency,
          receiptNumber: outcome.receiptNumber,
          referenceNumber: outcome.referenceNumber,
          paymentMethod: outcome.paymentMethod,
          proofUrl: outcome.proofUrl,
          newStatus: outcome.newStatus,
          notes: outcome.notes,
          receiptQueued: Boolean(outcome.receiptDispatch?.queued),
        },
      });

      const autoSentNotice = outcome.receiptDispatch?.queued
        ? ' The receipt is being sent to the client.'
        : '';
      req.flash(
        'success',
        `Payment of ${formatCurrency(outcome.paymentAmount, outcome.currency)} recorded successfully (Receipt: ${outcome.receiptNumber}).${autoSentNotice}`
      );
      res.redirect(`/invoices/${invoiceId}`);
    } catch (error) {
      invoiceLogger.error('Failed to record manual payment', { error: String(error) });
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await InvoiceService.getEditFormData(
        String(req.params.id),
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN'
      );

      if (!data) {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }

      if ((req as any).isSubscriptionRestricted && !data.invoice.requires_doc_payment) {
        req.flash('warning', 'Your subscription has expired. Renew your plan to edit existing workspace invoices.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      res.render('pages/invoices/edit', {
        title: `Edit invoice ${data.invoice.invoice_number}`,
        invoice: data.invoice,
        items: data.items,
        clients: data.clients,
        projects: data.projects,
        sourceQuotation: data.sourceQuotation,
        tenantDefaultCurrency: req.tenant?.defaultCurrency || null,
        popularCurrencies: POPULAR_CURRENCIES,
        otherWorldCurrencies: OTHER_WORLD_CURRENCIES,
        taxMeta: resolveDocumentTaxMeta(data.invoice),
        taxClassificationOptions: TAX_CLASSIFICATION_OPTIONS,
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      invoiceLogger.error('Failed to show edit invoice form', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const outcome = await InvoiceService.updateInvoice({
        invoiceId,
        tenantId: req.tenantId,
        isSuper: req.user?.role === 'SUPER_ADMIN',
        body: req.body || {},
        requirePayPerDocOnly: Boolean((req as any).isSubscriptionRestricted),
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if (outcome.status === 'SUBSCRIPTION_RESTRICTED') {
        req.flash('warning', 'Your subscription has expired. Renew your plan to edit existing workspace invoices.');
        res.redirect('/subscription/pay?from=create');
        return;
      }
      if (outcome.status === 'QUOTATION_ORIGIN') {
        req.flash(
          'info',
          `This invoice was generated from Quotation ${outcome.quotationNumber}. Please edit the source quotation, which will automatically update this invoice.`
        );
        res.redirect(`/quotations/${outcome.quotationId}/edit`);
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect(`/invoices/${invoiceId}/edit`);
        return;
      }

      const updatedCurrency = normalizeCurrencyCode(req.body?.currency || outcome.invoice.currency);
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'INVOICE',
        entityId: invoiceId,
        description: `Updated invoice ${outcome.invoice.invoice_number} (New Total: ${formatCurrency(outcome.grandTotal, updatedCurrency)})`,
        metadata: {
          invoiceId,
          totalAmount: outcome.grandTotal,
          currency: updatedCurrency,
          subtotal: outcome.subtotal,
          taxAmount: outcome.taxAmount,
          balanceDue: outcome.balanceDue,
        },
      });

      req.flash('success', `Invoice ${outcome.invoice.invoice_number} updated successfully.`);
      res.redirect(`/invoices/${invoiceId}`);
    } catch (error) {
      invoiceLogger.error('Failed to update invoice', { error: String(error) });
      next(error);
    }
  };

  deleteInvoice = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const invoice = await InvoiceService.deleteInvoice(
        invoiceId,
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN'
      );

      if (!invoice) {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'INVOICE',
        entityId: invoiceId,
        description: `Deleted invoice ${invoice.invoice_number} (Total: KES ${invoice.total_amount})`,
        metadata: {
          invoiceId,
          invoiceNumber: invoice.invoice_number,
          totalAmount: invoice.total_amount,
          amountPaid: invoice.amount_paid,
          balanceDue: invoice.balance_due,
          quotationId: invoice.quotation_id,
          clientId: invoice.client_id,
        },
      });

      if (invoice.quotation_id) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'QUOTATION',
          entityId: invoice.quotation_id,
          description: `Reverted quotation status to APPROVED after deletion of Invoice ${invoice.invoice_number}`,
          metadata: { quotationId: invoice.quotation_id, deletedInvoiceId: invoiceId },
        });
      }

      req.flash(
        'success',
        `Invoice ${invoice.invoice_number} deleted successfully. ${invoice.quotation_id ? 'Source quotation status reverted.' : ''}`
      );
      res.redirect('/invoices');
    } catch (error) {
      invoiceLogger.error('Failed to delete invoice', { error: String(error) });
      next(error);
    }
  };

  initiateDocUnlockStk = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const outcome = await InvoiceService.initiateUnlockStk({
        invoiceId: String(req.params.id),
        tenantId,
        userId: req.user?.id,
        phoneNumber: String(req.body?.phoneNumber || ''),
      });
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error) {
      invoiceLogger.error('Failed to initiate invoice unlock STK push', { error: String(error) });
      res.status(500).json({ success: false, message: 'Could not start M-Pesa payment. Please try again.' });
    }
  };

  checkDocUnlockStatus = async (req: Request, res: Response): Promise<void> => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }
      const status = await InvoiceService.checkUnlockStatus(String(req.params.id), tenantId);
      res.json({ success: true, ...status });
    } catch (error) {
      invoiceLogger.error('Failed to check invoice unlock status', { error: String(error) });
      res.status(500).json({ success: false, isPaid: false });
    }
  };

  confirmDocUnlock = async (req: Request, res: Response): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const outcome = await InvoiceService.confirmDocUnlock({
        invoiceId,
        tenantId,
        mpesaCode: String(req.body?.mpesaCode || ''),
      });

      if (outcome.statusCode === 200 && outcome.refCode) {
        await ActionLogService.record(req, {
          action: AuditAction.PAYMENT,
          entityType: 'INVOICE',
          entityId: invoiceId,
          description: `Unlocked Pay-Per-Document invoice (Ref: ${outcome.refCode}, KES ${outcome.amount})`,
          metadata: { refCode: outcome.refCode, amount: outcome.amount },
        });
      }

      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error) {
      invoiceLogger.error('Failed to confirm invoice unlock', { error: String(error) });
      res.status(500).json({ success: false, message: 'Could not verify payment.' });
    }
  };

  retryEtims = async (req: Request, res: Response): Promise<void> => {
    const invoiceId = String(req.params.id);
    try {
      const outcome = await InvoiceService.getInvoiceDetail({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        includePayments: false,
        includePdfBranding: false,
      });
      if (outcome.status !== 'OK') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      const result = await EtimsService.submitInvoice(invoiceId);
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'INVOICE',
        entityId: invoiceId,
        description: result.success ? `Sent invoice to KRA eTIMS: ${result.message}` : `KRA eTIMS submission failed: ${result.message}`,
      });
      req.flash(result.success ? 'success' : 'error', result.message);
    } catch (error) {
      invoiceLogger.error('eTIMS retry failed', { invoiceId, error: String(error) });
      req.flash('error', 'Could not send the invoice to KRA. Try again shortly.');
    }
    res.redirect(`/invoices/${invoiceId}`);
  };

  sendReminder = async (req: Request, res: Response): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const rawChannel = String(req.body?.channel || 'email').toLowerCase();
      const truthy = (v: any) => v === true || v === 'true' || v === '1' || v === 'on';
      const sms = rawChannel === 'sms' || truthy(req.body?.sms);
      const channel: 'email' | 'whatsapp' | 'both' | 'none' =
        rawChannel === 'sms' || rawChannel === 'none'
          ? 'none'
          : rawChannel === 'whatsapp' || rawChannel === 'both'
            ? rawChannel
            : 'email';

      const outcome = await InvoiceService.sendPaymentReminder({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        channel,
        overrideEmail: typeof req.body?.email === 'string' ? req.body.email : undefined,
        overridePhone: typeof req.body?.phone === 'string' ? req.body.phone : undefined,
        sms,
        smsConsent: truthy(req.body?.smsConsent),
      });

      if (outcome.payload.success) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'INVOICE',
          entityId: invoiceId,
          description: `Sent invoice payment reminder (${channel}${sms ? ' + sms' : ''})`,
          metadata: { channel, sms, email: outcome.payload.email, whatsapp: outcome.payload.whatsapp, smsResult: (outcome.payload as any).sms },
        });
      }

      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      invoiceLogger.error('Failed to send invoice reminder', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to dispatch payment reminder.' });
    }
  };

  downloadFullReceipt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const built = await InvoiceService.getFullReceiptPayload({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        templateOverride: typeof req.query.template === 'string' ? req.query.template : undefined,
        colorOverride: typeof req.query.color === 'string' ? req.query.color : undefined,
      });

      if (built.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if (built.status === 'FORBIDDEN') {
        req.flash('error', 'You do not have permission to download this receipt.');
        res.redirect('/invoices');
        return;
      }
      if (built.status === 'NOT_FULLY_PAID') {
        req.flash('warning', 'A full settlement receipt can only be generated once the invoice is fully paid.');
        res.redirect(`/invoices/${invoiceId}`);
        return;
      }

      if (isDocumentLocked(built.invoice, req)) {
        req.flash('warning', `Please unlock Invoice ${built.invoice.invoice_number} before downloading its receipt.`);
        res.redirect(`/invoices/${invoiceId}?unlock=1`);
        return;
      }

      const isPaidSingleDoc = Boolean(
        built.invoice.requires_doc_payment && built.invoice.doc_payment_status === 'PAID'
      );
      if (
        ((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) &&
        !isPaidSingleDoc
      ) {
        req.flash(
          'warning',
          'Your subscription has expired. Renew your plan to download workspace receipts.'
        );
        res.redirect('/subscription/pay?from=create');
        return;
      }

      await pdfService.generateReceiptPdf(built.payload, res);
    } catch (error) {
      invoiceLogger.error('Failed to download full invoice receipt PDF', { error: String(error) });
      next(error);
    }
  };

  downloadPaymentReceipt = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const paymentId = String(req.params.paymentId);
      const built = await InvoiceService.getPaymentReceiptPayload({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        paymentId,
        templateOverride: typeof req.query.template === 'string' ? req.query.template : undefined,
        colorOverride: typeof req.query.color === 'string' ? req.query.color : undefined,
      });

      if (built.status === 'NOT_FOUND') {
        req.flash('error', 'Invoice not found.');
        res.redirect('/invoices');
        return;
      }
      if (built.status === 'FORBIDDEN') {
        req.flash('error', 'You do not have permission to download this receipt.');
        res.redirect('/invoices');
        return;
      }
      if (built.status === 'PAYMENT_NOT_FOUND') {
        req.flash('error', 'Payment record not found.');
        res.redirect(`/invoices/${invoiceId}`);
        return;
      }
      if (built.status === 'PAYMENT_NOT_COMPLETED') {
        req.flash('warning', 'Receipts can only be generated for completed payments.');
        res.redirect(`/invoices/${invoiceId}`);
        return;
      }

      if (isDocumentLocked(built.invoice, req)) {
        req.flash('warning', `Please unlock Invoice ${built.invoice.invoice_number} before downloading its receipt.`);
        res.redirect(`/invoices/${invoiceId}?unlock=1`);
        return;
      }

      const isPaidSingleDoc = Boolean(
        built.invoice.requires_doc_payment && built.invoice.doc_payment_status === 'PAID'
      );
      if (
        ((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) &&
        !isPaidSingleDoc
      ) {
        req.flash(
          'warning',
          'Your subscription has expired. Renew your plan to download workspace receipts.'
        );
        res.redirect('/subscription/pay?from=create');
        return;
      }

      await pdfService.generateReceiptPdf(built.payload, res);
    } catch (error) {
      invoiceLogger.error('Failed to download payment receipt PDF', { error: String(error) });
      next(error);
    }
  };

  sendFullReceipt = async (req: Request, res: Response): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const channel = normalizeReceiptChannel(req.body?.channel || req.tenant?.autoReceiptChannel || 'EMAIL');

      const outcome = await InvoiceService.sendReceiptManually({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        channel,
        overrideEmail: typeof req.body?.email === 'string' ? req.body.email : undefined,
        overridePhone: typeof req.body?.phone === 'string' ? req.body.phone : undefined,
        templateOverride: typeof req.body?.template === 'string' ? req.body.template : undefined,
        colorOverride: typeof req.body?.color === 'string' ? req.body.color : undefined,
      });

      if (outcome.payload.success) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'INVOICE',
          entityId: invoiceId,
          description: `Sent full settlement receipt (${outcome.payload.receiptNumber || ''}) via ${channel}`,
          metadata: {
            channel,
            receiptType: 'FULL_SETTLEMENT',
            receiptNumber: outcome.payload.receiptNumber,
            email: outcome.payload.email,
            whatsapp: outcome.payload.whatsapp,
          },
        });
      }

      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      invoiceLogger.error('Failed to send full invoice receipt', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to send full receipt.' });
    }
  };

  sendPaymentReceipt = async (req: Request, res: Response): Promise<void> => {
    try {
      const invoiceId = String(req.params.id);
      const paymentId = String(req.params.paymentId);
      const channel = normalizeReceiptChannel(req.body?.channel || req.tenant?.autoReceiptChannel || 'EMAIL');

      const outcome = await InvoiceService.sendReceiptManually({
        user: req.user,
        tenantId: req.tenantId,
        invoiceId,
        paymentId,
        channel,
        overrideEmail: typeof req.body?.email === 'string' ? req.body.email : undefined,
        overridePhone: typeof req.body?.phone === 'string' ? req.body.phone : undefined,
        templateOverride: typeof req.body?.template === 'string' ? req.body.template : undefined,
        colorOverride: typeof req.body?.color === 'string' ? req.body.color : undefined,
      });

      if (outcome.payload.success) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'PAYMENT',
          entityId: paymentId,
          description: `Sent payment receipt (${outcome.payload.receiptNumber || ''}) via ${channel}`,
          metadata: {
            invoiceId,
            paymentId,
            channel,
            receiptType: 'PAYMENT',
            receiptNumber: outcome.payload.receiptNumber,
            email: outcome.payload.email,
            whatsapp: outcome.payload.whatsapp,
          },
        });
      }

      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error: any) {
      invoiceLogger.error('Failed to send payment receipt', { error: error?.message });
      res.status(500).json({ success: false, message: 'Failed to send payment receipt.' });
    }
  };
}

export default new InvoiceController();
