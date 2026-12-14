// ══════════════════════════════════════════════════════════════════════
// Quotation Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AuditAction, TaxPricingMode } from '../models/types';
import { QuotationService } from '../services/quotation.service';
import { isDocumentLocked, shouldRequireDocPayment } from '../services/docUnlock.service';
import {
  isPlatformC2bConfigured,
  getEffectivePlatformC2bShortcode,
  getEffectivePlatformC2bShortcodeType,
} from '../services/platformMpesaC2b.service';
import ActionLogService from '../services/actionLog.service';
import pdfService from '../services/pdf.service';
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
import logger from '../utils/logger';

const quoteLogger = logger.child('QuotationController');

export class QuotationController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 10);
      const { rows, total } = await QuotationService.listQuotations({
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

      res.render('pages/quotations/index', {
        title: 'Quotations',
        quotations: rows,
        pagination,
        filters: params,
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      quoteLogger.error('Failed to list quotations', { error: String(error) });
      next(error);
    }
  };

  showNew = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) && (req as any).payPerDocEnabled === false) {
        req.flash('warning', 'Your subscription is inactive. Please renew your subscription to create new quotations.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const isSuper = req.user?.role === 'SUPER_ADMIN';
      if (!req.tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const formData = await QuotationService.getNewFormData({
        user: req.user,
        tenantId: req.tenantId,
        quotePrefix: req.tenant?.quotePrefix,
      });

      res.render('pages/quotations/new', {
        title: 'New quotation',
        clients: formData.clients,
        projects: formData.projects,
        quotationNumber: formData.quotationNumber,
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
        req.flash('warning', 'Your subscription is inactive. Please renew your subscription to create new quotations.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const outcome = await QuotationService.createQuotation({
        user: req.user,
        tenantId: req.tenantId,
        quotePrefix: req.tenant?.quotePrefix,
        tenantDefaultCurrency: req.tenant?.defaultCurrency || null,
        requiresDocPayment: shouldRequireDocPayment(req),
        body: req.body || {},
      });

      if (outcome.status === 'LOGIN_REQUIRED') {
        res.redirect('/auth/login');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect('/quotations/new');
        return;
      }

      if (outcome.requiresDocPayment && outcome.docPaymentAmount) {
        req.flash(
          'info',
          `Quotation ${outcome.quotationNumber} drafted! Pay KES ${outcome.docPaymentAmount} via M-Pesa to unlock PDF download and printing.`
        );
        res.redirect(`/quotations/${outcome.created.id}?unlock=1`);
        return;
      }

      req.flash('success', `Quotation ${outcome.quotationNumber} generated successfully.`);
      res.redirect(`/quotations/${outcome.created.id}`);
    } catch (error) {
      quoteLogger.error('Failed to create quotation', { error: String(error) });
      next(error);
    }
  };

  show = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await QuotationService.getQuotationDetail({
        user: req.user,
        tenantId: req.tenantId,
        quoteId: String(req.params.id),
        includePdfBranding: true,
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Quotation not found.');
        res.redirect('/quotations');
        return;
      }
      if (outcome.status === 'FORBIDDEN') {
        req.flash('error', 'You do not have permission to view this quotation.');
        res.redirect('/quotations');
        return;
      }

      const { quotation, items, platformSettings } = outcome;
      const docLocked = isDocumentLocked(quotation, req);
      const docUnlockPrice = Math.max(1, Math.round(platformSettings.payPerQuotationPrice || 10));

      res.render('pages/quotations/show', {
        title: `Quotation ${quotation.quotation_number}`,
        quotation,
        items,
        taxMeta: resolveDocumentTaxMeta(quotation),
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
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      quoteLogger.error('Failed to show quotation', { error: String(error) });
      next(error);
    }
  };

  convertToInvoice = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) && (req as any).payPerDocEnabled === false) {
        req.flash('warning', 'Your subscription is inactive. Please renew your subscription to convert quotations.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const outcome = await QuotationService.convertToInvoice({
        user: req.user,
        tenantId: req.tenantId,
        quoteId: String(req.params.id),
        invoicePrefix: req.tenant?.invoicePrefix,
        requiresDocPayment: shouldRequireDocPayment(req),
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Quotation not found.');
        res.redirect('/quotations');
        return;
      }
      if (outcome.status === 'ALREADY_CONVERTED') {
        req.flash('info', 'This quotation has already been converted to an invoice.');
        res.redirect(`/invoices/${outcome.convertedInvoiceId}`);
        return;
      }

      if (outcome.requiresDocPayment && outcome.docPaymentAmount) {
        req.flash(
          'info',
          `Quotation converted to Invoice ${outcome.invoiceNumber}! Pay KES ${outcome.docPaymentAmount} via M-Pesa to unlock PDF download and printing.`
        );
        res.redirect(`/invoices/${outcome.newInvoiceId}?unlock=1`);
        return;
      }

      req.flash('success', `Quotation successfully converted to Invoice ${outcome.invoiceNumber}!`);
      res.redirect(`/invoices/${outcome.newInvoiceId}`);
    } catch (error) {
      quoteLogger.error('Failed to convert quotation to invoice', { error: String(error) });
      next(error);
    }
  };

  downloadPdf = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const quoteId = String(req.params.id);

      const outcome = await QuotationService.getQuotationDetail({
        user: req.user,
        tenantId: req.tenantId,
        quoteId,
        includePdfBranding: true,
      });

      if (outcome.status === 'NOT_FOUND') {
        res.status(404).send('Quotation not found');
        return;
      }
      if (outcome.status === 'FORBIDDEN') {
        res.status(403).send('You do not have permission to download this quotation.');
        return;
      }

      if (isDocumentLocked(outcome.quotation, req)) {
        req.flash(
          'warning',
          `Please pay KES ${outcome.platformSettings.payPerQuotationPrice} via M-Pesa to unlock PDF download for Quotation ${outcome.quotation.quotation_number}.`
        );
        res.redirect(`/quotations/${quoteId}?unlock=1`);
        return;
      }

      const isPaidSingleDoc = Boolean(
        outcome.quotation.requires_doc_payment && outcome.quotation.doc_payment_status === 'PAID'
      );
      if (
        ((req as any).isSubscriptionCancelled || (req as any).isSubscriptionRestricted) &&
        !isPaidSingleDoc
      ) {
        req.flash(
          'warning',
          'Your subscription has expired. Renew your plan to download archived workspace quotations, or generate a new single pay-per-document quotation.'
        );
        res.redirect('/subscription/pay?from=create');
        return;
      }

      const payload = QuotationService.buildPdfPayload(
        outcome.quotation,
        outcome.items,
        req.query.template as string | undefined,
        req.query.color as string | undefined
      );

      await pdfService.generateDocumentPdf(payload, res);
    } catch (error) {
      quoteLogger.error('Failed to generate quotation PDF', { error: String(error) });
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await QuotationService.getEditFormData(
        String(req.params.id),
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN'
      );

      if (!data) {
        req.flash('error', 'Quotation not found.');
        res.redirect('/quotations');
        return;
      }

      if ((req as any).isSubscriptionRestricted && !data.quotation.requires_doc_payment) {
        req.flash('warning', 'Your subscription has expired. Renew your plan to edit existing workspace quotations.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      res.render('pages/quotations/edit', {
        title: `Edit quotation ${data.quotation.quotation_number}`,
        quotation: data.quotation,
        items: data.items,
        clients: data.clients,
        projects: data.projects,
        linkedInvoice: data.linkedInvoice,
        tenantDefaultCurrency: req.tenant?.defaultCurrency || null,
        popularCurrencies: POPULAR_CURRENCIES,
        otherWorldCurrencies: OTHER_WORLD_CURRENCIES,
        taxMeta: resolveDocumentTaxMeta(data.quotation),
        taxClassificationOptions: TAX_CLASSIFICATION_OPTIONS,
        formatKES,
        formatCurrency,
      });
    } catch (error) {
      quoteLogger.error('Failed to show edit quotation form', { error: String(error) });
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const quoteId = String(req.params.id);
      const outcome = await QuotationService.updateQuotation({
        quoteId,
        tenantId: req.tenantId,
        isSuper: req.user?.role === 'SUPER_ADMIN',
        body: req.body || {},
        requirePayPerDocOnly: Boolean((req as any).isSubscriptionRestricted),
      });

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Quotation not found.');
        res.redirect('/quotations');
        return;
      }
      if (outcome.status === 'SUBSCRIPTION_RESTRICTED') {
        req.flash('warning', 'Your subscription has expired. Renew your plan to edit existing workspace quotations.');
        res.redirect('/subscription/pay?from=create');
        return;
      }
      if (outcome.status === 'VALIDATION_ERROR') {
        req.flash('error', outcome.error);
        res.redirect(`/quotations/${quoteId}/edit`);
        return;
      }

      const updatedCurrency = normalizeCurrencyCode(req.body?.currency || outcome.quotation.currency);
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'QUOTATION',
        entityId: quoteId,
        description: `Updated quotation ${outcome.quotation.quotation_number} (New Total: ${formatCurrency(outcome.grandTotal, updatedCurrency)})`,
        metadata: {
          quotationId: quoteId,
          totalAmount: outcome.grandTotal,
          currency: updatedCurrency,
          subtotal: outcome.subtotal,
          taxAmount: outcome.taxAmount,
        },
      });

      if (outcome.syncedInvoice) {
        await ActionLogService.record(req, {
          action: AuditAction.UPDATE,
          entityType: 'INVOICE',
          entityId: outcome.syncedInvoice.id,
          description: `Synchronized invoice ${outcome.syncedInvoice.invoiceNumber} from updated Quotation ${outcome.quotation.quotation_number}`,
          metadata: {
            invoiceId: outcome.syncedInvoice.id,
            sourceQuotationId: quoteId,
            newTotal: outcome.grandTotal,
            newBalance: outcome.syncedInvoice.newBalance,
          },
        });
        req.flash(
          'success',
          `Quotation ${outcome.quotation.quotation_number} updated and synchronized to Invoice ${outcome.syncedInvoice.invoiceNumber} successfully!`
        );
      } else {
        req.flash('success', `Quotation ${outcome.quotation.quotation_number} updated successfully.`);
      }

      res.redirect(`/quotations/${quoteId}`);
    } catch (error) {
      quoteLogger.error('Failed to update quotation', { error: String(error) });
      next(error);
    }
  };

  updateTax = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const quoteId = String(req.params.id);
      const result = await QuotationService.updateTax(
        quoteId,
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN',
        req.body || {},
        Boolean((req as any).isSubscriptionRestricted)
      );

      if (!result) {
        req.flash('error', 'Quotation not found.');
        res.redirect('/quotations');
        return;
      }
      if ('subscriptionRestricted' in result && result.subscriptionRestricted) {
        req.flash('warning', 'Your subscription has expired. Renew your plan to modify existing workspace quotations.');
        res.redirect('/subscription/pay?from=create');
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'QUOTATION',
        entityId: quoteId,
        description: `Updated tax settings to ${result.taxMeta.classificationLabel} on quotation ${result.quotation.quotation_number}`,
        metadata: {
          newIncludeVat: result.newIncludeVat,
          newTaxType: result.newTaxType,
          newPricingMode: result.newPricingMode,
          newTotalAmount: result.newTotalAmount,
          newTotalTax: result.newTotalTax,
          syncedInvoiceNumber: result.syncedInvoiceNumber,
        },
      });

      const syncNote = result.syncedInvoiceNumber
        ? ` Synced to Invoice ${result.syncedInvoiceNumber}.`
        : '';
      req.flash('success', `Quotation tax updated: ${result.taxMeta.classificationLabel}.${syncNote}`);
      res.redirect(`/quotations/${quoteId}`);
    } catch (error) {
      quoteLogger.error('Failed to update quotation tax', { error: String(error) });
      next(error);
    }
  };

  deleteQuotation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const quoteId = String(req.params.id);
      const outcome = await QuotationService.deleteQuotation(
        quoteId,
        req.tenantId,
        req.user?.role === 'SUPER_ADMIN'
      );

      if (outcome.status === 'NOT_FOUND') {
        req.flash('error', 'Quotation not found.');
        res.redirect('/quotations');
        return;
      }
      if (outcome.status === 'HAS_INVOICE') {
        req.flash(
          'error',
          `Cannot delete Quotation ${outcome.quotation.quotation_number} because it has progressed to Invoice ${outcome.linkedInvoiceNumber}. You must delete Invoice ${outcome.linkedInvoiceNumber} first.`
        );
        res.redirect(`/quotations/${quoteId}`);
        return;
      }

      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'QUOTATION',
        entityId: quoteId,
        description: `Deleted quotation ${outcome.quotation.quotation_number} (Total: KES ${outcome.quotation.total_amount})`,
        metadata: {
          quotationId: quoteId,
          quotationNumber: outcome.quotation.quotation_number,
          title: outcome.quotation.title,
          clientId: outcome.quotation.client_id,
          totalAmount: outcome.quotation.total_amount,
          subtotal: outcome.quotation.subtotal,
          taxAmount: outcome.quotation.tax_amount,
        },
      });

      req.flash('success', `Quotation ${outcome.quotation.quotation_number} deleted successfully.`);
      res.redirect('/quotations');
    } catch (error) {
      quoteLogger.error('Failed to delete quotation', { error: String(error) });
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

      const outcome = await QuotationService.initiateUnlockStk({
        quoteId: String(req.params.id),
        tenantId,
        userId: req.user?.id,
        phoneNumber: String(req.body?.phoneNumber || ''),
      });
      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error) {
      quoteLogger.error('Failed to initiate quotation unlock STK push', { error: String(error) });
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
      const status = await QuotationService.checkUnlockStatus(String(req.params.id), tenantId);
      res.json({ success: true, ...status });
    } catch (error) {
      quoteLogger.error('Failed to check quotation unlock status', { error: String(error) });
      res.status(500).json({ success: false, isPaid: false });
    }
  };

  confirmDocUnlock = async (req: Request, res: Response): Promise<void> => {
    try {
      const quoteId = String(req.params.id);
      const tenantId = req.tenantId;
      if (!tenantId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }

      const outcome = await QuotationService.confirmDocUnlock({
        quoteId,
        tenantId,
        mpesaCode: String(req.body?.mpesaCode || ''),
      });

      if (outcome.statusCode === 200 && outcome.refCode) {
        await ActionLogService.record(req, {
          action: AuditAction.PAYMENT,
          entityType: 'QUOTATION',
          entityId: quoteId,
          description: `Unlocked Pay-Per-Document quotation (Ref: ${outcome.refCode}, KES ${outcome.amount})`,
          metadata: { refCode: outcome.refCode, amount: outcome.amount },
        });
      }

      res.status(outcome.statusCode).json(outcome.payload);
    } catch (error) {
      quoteLogger.error('Failed to confirm quotation unlock', { error: String(error) });
      res.status(500).json({ success: false, message: 'Could not verify payment.' });
    }
  };
}

export default new QuotationController();
