// ══════════════════════════════════════════════════════════════════════
// Invoice Management Service
// Handles listing, creation, verification hashing, VAT toggle, manual payments, edits, PDF & unlock
// ══════════════════════════════════════════════════════════════════════

import { isTaxEinvoicingActive, buildEtimsBlock } from '../utils/taxEinvoicing';
import { EtimsService } from './etims.service';
import { InvoiceModel } from '../models/invoice.model';
import { PaymentModel } from '../models/payment.model';
import { QuotationModel } from '../models/quotation.model';
import { ClientModel } from '../models/client.model';
import { ProjectModel } from '../models/project.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { InvoiceStatus, ReceiptChannel, TaxPricingMode, TaxType } from '../models/types';
import {
  calculateInvoiceTotals,
  getTaxRateForType,
  normalizePricingMode,
  normalizeTaxClassification,
  resolveDocumentTaxMeta,
  roundCurrency,
} from '../utils/taxCalculator';
import { formatCurrency, normalizeCurrencyCode, isValidCurrencyCode } from '../utils/currencies';
import { ReceiptService, normalizeReceiptChannel, normalizeReceiptFields } from './receipt.service';
import { isAssignedProjectsOnly } from '../middleware/rbac';
import {
  generateNextDocNumber,
  resolveDocumentRecipient,
  resolveOptionalProject,
  initiateDocumentUnlockStk,
  checkDocumentUnlockStatus,
  markDocumentUnlocked,
} from './docUnlock.service';
import { reconcilePlatformC2bForDocUnlock } from './platformMpesaC2b.service';
import storageService from './storage.service';
import { emailService } from './email.service';
import { whatsappService } from './whatsapp.service';
import { SmsService, SmsTemplates } from './sms.service';
import { NotificationQuotaService } from './notificationQuota.service';
import { NotificationModel } from '../models/notification.model';
import { TenantModel } from '../models/tenant.model';
import appConfig from '../config/app';
import { JobQueue } from '../queue/jobQueue';
import { isPlausibleEmail } from '../utils/emailAddress';
import logger from '../utils/logger';
import { simulatedPaymentsAllowed } from '../utils/paymentSimulation';

const invoiceLogger = logger.child('InvoiceService');

export class InvoiceService {
  static async listInvoices(params: {
    user: any;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    status?: string;
    limit: number;
    offset: number;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;

    return InvoiceModel.findPaginated({
      tenantId: filterTenantId,
      scopedUserId,
      search: params.search,
      startDate: params.startDate,
      endDate: params.endDate,
      status: params.status,
      limit: params.limit,
      offset: params.offset,
    });
  }

  static async getNewFormData(params: { user: any; tenantId?: string; invoicePrefix?: string }) {
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;

    const [clients, projects] = await Promise.all([
      ClientModel.findActiveForSelect(params.tenantId || null),
      ProjectModel.findActiveForSelect(params.tenantId || null, scopedUserId),
    ]);

    const invoiceNumber = await generateNextDocNumber(
      params.tenantId as string,
      'INVOICE',
      params.invoicePrefix
    );

    return { clients, projects, invoiceNumber };
  }

  static async createInvoice(params: {
    user: any;
    tenantId: string;
    tenantKraPin?: string | null;
    invoicePrefix?: string;
    tenantDefaultCurrency?: string | null;
    requiresDocPayment: boolean;
    body: Record<string, any>;
  }) {
    const {
      title,
      dueDate,
      notes,
      terms,
      itemDescriptions,
      itemQuantities,
      itemUnitPrices,
      includeVat,
      taxType: rawTaxType,
      pricingMode: rawPricingMode,
    } = params.body;

    const resolvedRecipient = await resolveDocumentRecipient(params.tenantId, params.body);
    if (!resolvedRecipient.valid) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: resolvedRecipient.error || 'Please select a client or enter recipient details.',
      };
    }

    if (!dueDate) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Due date is required.' };
    }

    const submittedInvNum =
      typeof params.body.invoiceNumber === 'string' ? params.body.invoiceNumber.trim() : '';
    const invoiceNumber =
      params.requiresDocPayment || !submittedInvNum
        ? await generateNextDocNumber(params.tenantId, 'INVOICE', params.invoicePrefix)
        : submittedInvNum;

    const projectId = await resolveOptionalProject(
      params.tenantId,
      params.body,
      resolvedRecipient.clientId
    );

    if (projectId && params.user && isAssignedProjectsOnly(params.user)) {
      const assigned = await ProjectModel.isUserAssignedToProject(projectId, params.user.id);
      if (!assigned) {
        return {
          status: 'VALIDATION_ERROR' as const,
          error: 'You can only create invoices for projects assigned to you.',
        };
      }
    }

    const taxType = normalizeTaxClassification(rawTaxType, includeVat);
    const pricingMode = normalizePricingMode(rawPricingMode);
    const taxRate = getTaxRateForType(taxType);
    const applyVat = taxType === TaxType.VAT_16;

    const descriptions = Array.isArray(itemDescriptions) ? itemDescriptions : [itemDescriptions];
    const quantities = Array.isArray(itemQuantities) ? itemQuantities : [itemQuantities];
    const unitPrices = Array.isArray(itemUnitPrices) ? itemUnitPrices : [itemUnitPrices];

    const rawItems: Array<{
      description: string;
      quantity: number;
      unitPrice: number;
      discountPercent: number;
      taxType: TaxType;
      taxRate: number;
      pricingMode: TaxPricingMode;
    }> = [];

    for (let i = 0; i < descriptions.length; i++) {
      if (descriptions[i] && String(descriptions[i]).trim()) {
        rawItems.push({
          description: String(descriptions[i]).trim(),
          quantity: parseFloat(quantities[i]) || 1,
          unitPrice: parseFloat(unitPrices[i]) || 0,
          discountPercent: 0,
          taxType,
          taxRate,
          pricingMode,
        });
      }
    }

    if (rawItems.length === 0) {
      return { status: 'VALIDATION_ERROR' as const, error: 'At least one line item is required.' };
    }

    const totals = calculateInvoiceTotals(rawItems, pricingMode);
    const taxAmount = totals.totalTax;
    const grandTotal = totals.grandTotal;

    const clientKraPin = resolvedRecipient.recipientKraPin || 'P000000000X';
    const tenantKraPin = params.tenantKraPin || 'P000000000X';
    const issueDate = new Date();

    // Verification data comes only from KRA once the invoice is accepted (see EtimsService)
    const etimsHash: string | null = null;
    const etimsQr: string | null = null;

    const platformSettings = params.requiresDocPayment
      ? await PlatformPaymentSettingsModel.getSettings()
      : null;
    const docPaymentAmount =
      params.requiresDocPayment && platformSettings ? platformSettings.payPerInvoicePrice : null;

    const submittedCurrency = typeof params.body.currency === 'string' ? params.body.currency.trim().toUpperCase() : '';
    const currency = normalizeCurrencyCode(submittedCurrency || params.tenantDefaultCurrency);
    const shouldSaveDefaultCurrency =
      Boolean(submittedCurrency && isValidCurrencyCode(submittedCurrency)) &&
      (params.body.saveAsDefaultCurrency === '1' ||
        params.body.saveAsDefaultCurrency === 'true' ||
        params.body.saveAsDefaultCurrency === 'on' ||
        params.body.saveAsDefaultCurrency === true);

    const invoice = await InvoiceModel.create({
      tenantId: params.tenantId,
      clientId: resolvedRecipient.clientId,
      projectId: projectId || null,
      invoiceNumber,
      title: title || 'Professional Services',
      status: InvoiceStatus.UNPAID,
      issueDate,
      dueDate: new Date(dueDate),
      subtotal: totals.subtotal,
      taxAmount,
      discountAmount: totals.totalDiscount,
      totalAmount: grandTotal,
      amountPaid: 0,
      balanceDue: grandTotal,
      currency,
      notes: notes || null,
      terms: terms || 'Payment due within 30 days.',
      tenantKraPin,
      clientKraPin,
      includeVat: applyVat,
      taxType,
      pricingMode,
      etimsVerificationHash: etimsHash,
      etimsQrPayload: etimsQr,
      recipientName: resolvedRecipient.recipientName,
      recipientEmail: resolvedRecipient.recipientEmail,
      recipientPhone: resolvedRecipient.recipientPhone,
      recipientAddress: resolvedRecipient.recipientAddress,
      recipientCity: resolvedRecipient.recipientCity,
      recipientKraPin: resolvedRecipient.recipientKraPin,
      requiresDocPayment: params.requiresDocPayment,
      docPaymentStatus: params.requiresDocPayment ? 'PENDING' : 'NOT_REQUIRED',
      docPaymentAmount,
      items: totals.calculatedItems.map((item, idx) => ({
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxType: item.taxType,
        taxRate: item.taxRate,
        lineTotal: item.lineTotal,
        lineTax: item.taxAmount,
        sortOrder: idx + 1,
      })),
    });

    if (shouldSaveDefaultCurrency) {
      await TenantModel.setDefaultCurrency(params.tenantId, currency);
    }

    // Tenants connected to KRA eTIMS: transmit straight away (the 5-minute queue retries failures)
    const issuingTenant = await TenantModel.findById(params.tenantId);
    if (isTaxEinvoicingActive(issuingTenant) && invoice.status !== InvoiceStatus.DRAFT) {
      EtimsService.submitInBackground(invoice.id);
    }

    return {
      status: 'OK' as const,
      invoice,
      currency,
      grandTotal,
      resolvedRecipient,
      projectId: projectId || null,
      requiresDocPayment: params.requiresDocPayment,
      docPaymentAmount,
    };
  }

  static async getInvoiceDetail(params: {
    user: any;
    tenantId?: string;
    invoiceId: string;
    includePayments?: boolean;
    includePdfBranding?: boolean;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const [invoice, items, payments] = await Promise.all([
      InvoiceModel.findDetailById(params.invoiceId, filterTenantId, Boolean(params.includePdfBranding)),
      InvoiceModel.findItemsByInvoiceId(params.invoiceId),
      params.includePayments ? PaymentModel.findRawByInvoice(params.invoiceId) : Promise.resolve([]),
    ]);

    if (!invoice) return { status: 'NOT_FOUND' as const };

    if (params.user && isAssignedProjectsOnly(params.user)) {
      if (!invoice.project_id) return { status: 'FORBIDDEN' as const };
      const assigned = await ProjectModel.isUserAssignedToProject(invoice.project_id, params.user.id);
      if (!assigned) return { status: 'FORBIDDEN' as const };
    }

    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    const notificationQuota = invoice.tenant_id
      ? await NotificationQuotaService.getTenantQuotaSummary(invoice.tenant_id)
      : null;
    return { status: 'OK' as const, invoice, items, payments, platformSettings, notificationQuota };
  }

  static async buildPdfPayload(invoice: any, items: any[], templateOverride?: string, colorOverride?: string) {
    const selectedTemplate = templateOverride || invoice.template || invoice.tenant_invoice_template || 'modern';
    const customColor = colorOverride || invoice.custom_color || invoice.tenant_primary_color || '#4F46E5';

    let displayFields: any = {};
    if (invoice.tenant_display_fields) {
      try {
        displayFields =
          typeof invoice.tenant_display_fields === 'string'
            ? JSON.parse(invoice.tenant_display_fields)
            : invoice.tenant_display_fields;
      } catch {}
    }

    return {
      type: 'invoice' as const,
      documentNumber: invoice.invoice_number,
      title: invoice.title,
      status: invoice.status,
      issueDate: invoice.issue_date,
      dueDateOrValidUntil: invoice.due_date,
      dueDateLabel: 'Due Date' as const,
      notes: invoice.notes,
      terms: invoice.terms,
      template: selectedTemplate,
      customColor,
      displayFields,
      includeVat: invoice.include_vat !== false && parseFloat(invoice.tax_amount) > 0,
      taxType: invoice.tax_type,
      pricingMode: invoice.pricing_mode,
      subtotal: invoice.subtotal,
      taxAmount: invoice.tax_amount,
      discountAmount: invoice.discount_amount,
      totalAmount: invoice.total_amount,
      amountPaid: invoice.amount_paid,
      balanceDue: invoice.balance_due,
      currency: normalizeCurrencyCode(invoice.currency || invoice.tenant_default_currency),
      etims: await buildEtimsBlock(invoice),
      tenant: {
        name: invoice.tenant_name || 'Organization',
        email: invoice.tenant_email,
        phone: invoice.tenant_phone,
        address: invoice.tenant_address,
        city: invoice.tenant_city,
        country: invoice.tenant_country,
        kraPin: invoice.tenant_kra_pin,
        logoUrl: invoice.tenant_logo_url,
        primaryColor: invoice.tenant_primary_color,
        secondaryColor: invoice.tenant_secondary_color,
        accentColor: invoice.tenant_accent_color,
        bankDetails: invoice.tenant_bank_details,
        paymentOptions: invoice.tenant_payment_options,
        darajaShortcode: invoice.tenant_daraja_shortcode,
        darajaShortcodeType: invoice.tenant_daraja_shortcode_type,
      },
      client: {
        name: invoice.client_name || 'Client',
        email: invoice.client_email,
        phone: invoice.client_phone,
        address: invoice.client_address,
        city: invoice.client_city,
        kraPin: invoice.client_kra_pin,
      },
      project: invoice.project_name ? { name: invoice.project_name, code: invoice.project_code } : null,
      items: items.map((it: any) => ({
        description: it.description,
        quantity: it.quantity,
        unitPrice: it.unit_price,
        taxType: it.tax_type,
        taxRate: it.tax_rate,
        lineTax: it.line_tax,
        lineTotal: it.line_total,
      })),
    };
  }

  static async customizeInvoice(params: {
    invoiceId: string;
    tenantId?: string;
    isSuper: boolean;
    body: Record<string, any>;
  }) {
    const filterTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    const { template, customColor, title, dueDate, notes, terms } = params.body;
    await InvoiceModel.customizeInvoice(params.invoiceId, filterTenantId, {
      template,
      customColor,
      title,
      dueDate: dueDate ? new Date(dueDate) : undefined,
      notes,
      terms,
    });
  }

  static async toggleVat(
    invoiceId: string,
    tenantId: string | undefined,
    isSuper: boolean,
    body?: Record<string, any>,
    requirePayPerDocOnly = false
  ) {
    const filterTenantId = tenantId && !isSuper ? tenantId : null;
    const invoice = await InvoiceModel.findRawByIdAndTenant(invoiceId, filterTenantId);
    if (!invoice) return null;
    if (requirePayPerDocOnly && !invoice.requires_doc_payment) {
      return { subscriptionRestricted: true as const };
    }

    const items = await InvoiceModel.findItemsByInvoiceId(invoiceId);
    const currentMeta = resolveDocumentTaxMeta(invoice);

    const hasExplicitTaxInput =
      body && (body.taxType !== undefined || body.pricingMode !== undefined);

    const newTaxType = hasExplicitTaxInput
      ? normalizeTaxClassification(body.taxType ?? currentMeta.taxType, body.includeVat)
      : currentMeta.isTaxableVat
        ? TaxType.EXEMPT
        : TaxType.VAT_16;

    const newPricingMode = hasExplicitTaxInput
      ? normalizePricingMode(body.pricingMode ?? currentMeta.pricingMode)
      : currentMeta.pricingMode;

    const newTaxRate = getTaxRateForType(newTaxType);
    const newIncludeVat = newTaxType === TaxType.VAT_16;

    const totals = calculateInvoiceTotals(
      items.map((item: any) => ({
        description: item.description,
        quantity: parseFloat(item.quantity) || 1,
        unitPrice: parseFloat(item.unit_price) || 0,
        discountPercent: parseFloat(item.discount_percent || 0) || 0,
        taxType: newTaxType,
        taxRate: newTaxRate,
        pricingMode: newPricingMode,
      })),
      newPricingMode
    );

    for (let i = 0; i < items.length; i++) {
      const calcItem = totals.calculatedItems[i];
      await InvoiceModel.updateItemTax(
        items[i].id,
        newTaxType,
        newTaxRate,
        calcItem.taxAmount,
        calcItem.lineTotal
      );
    }

    const discountAmount = parseFloat(invoice.discount_amount || 0);
    const newSubtotal = totals.subtotal;
    const newTotalTax = totals.totalTax;
    const newTotalAmount = Math.max(0, roundCurrency(totals.grandTotal - discountAmount));
    const currentAmountPaid = parseFloat(invoice.amount_paid || 0);
    const newBalanceDue = Math.max(0, roundCurrency(newTotalAmount - currentAmountPaid));

    await InvoiceModel.updateTotalsAndVat(invoiceId, filterTenantId, {
      subtotal: newSubtotal,
      taxAmount: newTotalTax,
      totalAmount: newTotalAmount,
      balanceDue: newBalanceDue,
      includeVat: newIncludeVat,
      taxType: newTaxType,
      pricingMode: newPricingMode,
    });

    const newMeta = resolveDocumentTaxMeta({
      taxType: newTaxType,
      pricingMode: newPricingMode,
      includeVat: newIncludeVat,
      taxAmount: newTotalTax,
    });

    return {
      invoice,
      newIncludeVat,
      newTaxType,
      newPricingMode,
      newTotalAmount,
      newTotalTax,
      taxMeta: newMeta,
    };
  }

  static async updateStatus(params: {
    invoiceId: string;
    tenantId?: string;
    isSuper: boolean;
    status?: string;
    body?: Record<string, any>;
  }) {
    if (!params.status) return { status: 'MISSING_STATUS' as const };
    const filterTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    const invoice = await InvoiceModel.findRawByIdAndTenant(params.invoiceId, filterTenantId);
    if (!invoice) return { status: 'NOT_FOUND' as const };

    const wasAlreadyPaid = invoice.status === 'PAID';
    let receiptDispatch: { dispatched: boolean; queued?: boolean; outcomes: any[] } | null = null;

    if (params.status === 'PAID') {
      const totalAmount = parseFloat(invoice.total_amount);
      await InvoiceModel.updateStatusAndBalances(params.invoiceId, filterTenantId, {
        status: params.status,
        amountPaid: totalAmount,
        balanceDue: 0,
      });

      if (!wasAlreadyPaid) {
        const body = params.body || {};
        const hasControl = body.hasFinalReceiptControl === '1';
        const overrideSend = hasControl
          ? (body.sendFinalReceiptNow === '1' || body.sendFinalReceiptNow === 'on' || body.sendFinalReceiptNow === 'true')
          : undefined;
        const overrideChannel =
          hasControl && body.finalReceiptChannel
            ? normalizeReceiptChannel(body.finalReceiptChannel)
            : undefined;

        receiptDispatch = await ReceiptService.handleAutomaticReceiptDispatch({
          invoiceId: params.invoiceId,
          tenantId: invoice.tenant_id,
          trigger: 'MARKED_PAID',
          invoiceIsNowPaid: true,
          overrideSend,
          overrideChannel,
        });
      }
    } else if (params.status === 'UNPAID') {
      const amountPaid = await PaymentModel.sumCompletedByInvoice(params.invoiceId);
      const totalAmount = parseFloat(invoice.total_amount);
      const balanceDue = Math.max(0, totalAmount - amountPaid);
      await InvoiceModel.updateStatusAndBalances(params.invoiceId, filterTenantId, {
        status: 'UNPAID',
        amountPaid,
        balanceDue,
      });
    } else {
      await InvoiceModel.updateStatusAndBalances(params.invoiceId, filterTenantId, {
        status: params.status,
      });
    }

    return { status: 'OK' as const, invoice, newStatus: params.status, receiptDispatch };
  }

  static async recordManualPayment(params: {
    invoiceId: string;
    tenantId?: string;
    isSuper: boolean;
    userId?: string;
    body: Record<string, any>;
    file?: Express.Multer.File;
  }) {
    const filterTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    const invoice = await InvoiceModel.findRawByIdAndTenant(params.invoiceId, filterTenantId);
    if (!invoice) return { status: 'NOT_FOUND' as const };

    const paymentAmount = parseFloat(params.body.amount || invoice.balance_due);
    if (isNaN(paymentAmount) || paymentAmount <= 0) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'Please enter a valid payment amount greater than zero.',
      };
    }

    const paymentMethod = params.body.paymentMethod || 'MANUAL';
    const referenceNumber = params.body.referenceNumber || params.body.transactionCode || null;
    const notes = params.body.notes || null;
    const paymentDate = params.body.paymentDate ? new Date(params.body.paymentDate) : new Date();

    let proofUrl: string | null = null;
    let proofFilename: string | null = null;

    if (params.file && params.tenantId) {
      try {
        const uploadRes = await storageService.uploadTenantFile(
          params.tenantId,
          params.file,
          'payment-proofs'
        );
        proofUrl = uploadRes.storagePath;
        proofFilename = params.file.originalname;
      } catch (uploadErr) {
        invoiceLogger.warn('Failed to upload proof document, continuing with payment recording', {
          error: String(uploadErr),
        });
      }
    }

    const tenantObj = await TenantModel.findById(invoice.tenant_id);
    const rf = normalizeReceiptFields(tenantObj?.receiptFields);
    const receiptNumber = await ReceiptService.generateNextReceiptNumber(
      invoice.tenant_id,
      rf.receiptPrefix
    );

    const createdPayment = await PaymentModel.createManualCompletedPayment({
      tenantId: invoice.tenant_id,
      invoiceId: params.invoiceId,
      amount: paymentAmount,
      paymentMethod,
      paymentDate,
      receiptNumber,
      referenceNumber,
      proofUrl,
      proofFilename,
      recordedByUserId: params.userId || null,
      notes,
    });

    const currentPaid = parseFloat(invoice.amount_paid || 0);
    const totalAmount = parseFloat(invoice.total_amount);
    const newPaid = Math.round((currentPaid + paymentAmount) * 100) / 100;
    const newBalance = Math.max(0, Math.round((totalAmount - newPaid) * 100) / 100);
    const newStatus = newBalance <= 0.01 ? 'PAID' : 'PARTIALLY_PAID';

    await InvoiceModel.updateStatusAndBalances(params.invoiceId, null, {
      status: newStatus,
      amountPaid: newPaid,
      balanceDue: newBalance <= 0.01 ? 0 : newBalance,
    });

    const hasReceiptControl = params.body.hasReceiptSendControl === '1';
    const overrideSend = hasReceiptControl
      ? (params.body.sendReceiptNow === '1' ||
          params.body.sendReceiptNow === 'on' ||
          params.body.sendReceiptNow === 'true')
      : undefined;
    const overrideChannel =
      hasReceiptControl && params.body.receiptChannel
        ? normalizeReceiptChannel(params.body.receiptChannel)
        : undefined;

    const receiptDispatch = await ReceiptService.handleAutomaticReceiptDispatch({
      invoiceId: params.invoiceId,
      tenantId: invoice.tenant_id,
      trigger: 'PAYMENT_RECEIVED',
      paymentId: createdPayment?.id,
      invoiceIsNowPaid: newStatus === 'PAID',
      overrideSend,
      overrideChannel,
    });

    return {
      status: 'OK' as const,
      invoice,
      paymentId: createdPayment?.id || null,
      currency: normalizeCurrencyCode(invoice.currency || tenantObj?.defaultCurrency),
      paymentAmount,
      receiptNumber,
      referenceNumber,
      paymentMethod,
      proofUrl,
      newStatus,
      notes,
      receiptDispatch,
    };
  }

  static async getEditFormData(invoiceId: string, tenantId: string | undefined, isSuper: boolean) {
    const filterTenantId = tenantId && !isSuper ? tenantId : null;
    const invoice = await InvoiceModel.findRawByIdAndTenant(invoiceId, filterTenantId);
    if (!invoice) return null;

    const [sourceQuotation, items, clients, projects] = await Promise.all([
      invoice.quotation_id ? QuotationModel.findRawByIdAndTenant(invoice.quotation_id, null) : Promise.resolve(null),
      InvoiceModel.findItemsByInvoiceId(invoiceId),
      ClientModel.findForEditSelect(invoice.tenant_id),
      ProjectModel.findAllForTenantSelect(invoice.tenant_id),
    ]);

    return { invoice, sourceQuotation, items, clients, projects };
  }

  static async updateInvoice(params: {
    invoiceId: string;
    tenantId?: string;
    isSuper: boolean;
    body: Record<string, any>;
    requirePayPerDocOnly?: boolean;
  }) {
    const filterTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    const invoice = await InvoiceModel.findRawByIdAndTenant(params.invoiceId, filterTenantId);
    if (!invoice) return { status: 'NOT_FOUND' as const };
    if (params.requirePayPerDocOnly && !invoice.requires_doc_payment) {
      return { status: 'SUBSCRIPTION_RESTRICTED' as const };
    }

    if (invoice.quotation_id) {
      const sourceQuotation = await QuotationModel.findRawByIdAndTenant(invoice.quotation_id, null);
      return {
        status: 'QUOTATION_ORIGIN' as const,
        quotationId: invoice.quotation_id,
        quotationNumber: sourceQuotation?.quotation_number || invoice.quotation_id,
      };
    }

    const { title, dueDate, terms, notes, includeVat, taxType: rawTaxType, pricingMode: rawPricingMode } = params.body;
    const taxType = normalizeTaxClassification(rawTaxType, includeVat);
    const pricingMode = normalizePricingMode(rawPricingMode);
    const taxRate = getTaxRateForType(taxType);
    const applyVat = taxType === TaxType.VAT_16;
    const resolvedRecipient = await resolveDocumentRecipient(invoice.tenant_id, params.body);
    const effectiveClientId = resolvedRecipient.valid ? resolvedRecipient.clientId : invoice.client_id;
    const effectiveRecipientName = resolvedRecipient.valid ? resolvedRecipient.recipientName : invoice.recipient_name;
    const effectiveRecipientEmail = resolvedRecipient.valid ? resolvedRecipient.recipientEmail : invoice.recipient_email;
    const effectiveRecipientPhone = resolvedRecipient.valid ? resolvedRecipient.recipientPhone : invoice.recipient_phone;
    const effectiveRecipientAddress = resolvedRecipient.valid ? resolvedRecipient.recipientAddress : invoice.recipient_address;
    const effectiveRecipientCity = resolvedRecipient.valid ? resolvedRecipient.recipientCity : invoice.recipient_city;
    const effectiveRecipientKraPin = resolvedRecipient.valid ? resolvedRecipient.recipientKraPin : invoice.recipient_kra_pin;
    const effectiveProjectId = await resolveOptionalProject(invoice.tenant_id, params.body, effectiveClientId);

    const descriptions = Array.isArray(params.body.itemDescriptions)
      ? params.body.itemDescriptions
      : params.body.itemDescriptions
        ? [params.body.itemDescriptions]
        : params.body.itemDescription
          ? [params.body.itemDescription]
          : [];
    const quantities = Array.isArray(params.body.itemQuantities)
      ? params.body.itemQuantities
      : params.body.itemQuantities
        ? [params.body.itemQuantities]
        : params.body.itemQty
          ? [params.body.itemQty]
          : [];
    const unitPrices = Array.isArray(params.body.itemUnitPrices)
      ? params.body.itemUnitPrices
      : params.body.itemUnitPrices
        ? [params.body.itemUnitPrices]
        : params.body.itemPrice
          ? [params.body.itemPrice]
          : [];

    const rawItems = descriptions
      .map((desc: string, i: number) => ({
        description: String(desc || '').trim(),
        quantity: parseFloat(quantities[i]) || 1,
        unitPrice: parseFloat(unitPrices[i]) || 0,
        discountPercent: 0,
        taxType,
        taxRate,
        pricingMode,
      }))
      .filter((item: any) => item.description.length > 0);

    if (rawItems.length === 0) {
      return { status: 'VALIDATION_ERROR' as const, error: 'At least one line item is required.' };
    }

    const totals = calculateInvoiceTotals(rawItems, pricingMode);
    const taxAmount = totals.totalTax;
    const grandTotal = totals.grandTotal;
    const amountPaid = parseFloat(invoice.amount_paid || 0);
    const balanceDue = Math.max(0, roundCurrency(grandTotal - amountPaid));
    const newStatus =
      balanceDue <= 0 && amountPaid > 0
        ? 'PAID'
        : amountPaid > 0
          ? 'PARTIALLY_PAID'
          : invoice.status === 'PAID'
            ? 'PAID'
            : 'UNPAID';

    const preparedItems = totals.calculatedItems.map((it, idx) => ({
      description: it.description,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      taxType: it.taxType,
      taxRate: it.taxRate,
      lineTotal: it.lineTotal,
      lineTax: it.taxAmount,
      sortOrder: idx + 1,
    }));

    await InvoiceModel.updateStandaloneWithItems(
      params.invoiceId,
      {
        clientId: effectiveClientId,
        projectId: effectiveProjectId,
        title: title || invoice.title,
        dueDate: dueDate ? new Date(dueDate) : invoice.due_date,
        subtotal: totals.subtotal,
        taxAmount,
        totalAmount: grandTotal,
        balanceDue,
        status: newStatus,
        includeVat: applyVat,
        taxType,
        pricingMode,
        currency: params.body.currency ? normalizeCurrencyCode(params.body.currency) : undefined,
        terms: terms !== undefined ? terms : invoice.terms,
        notes: notes !== undefined ? notes : invoice.notes,
        recipientName: effectiveRecipientName,
        recipientEmail: effectiveRecipientEmail,
        recipientPhone: effectiveRecipientPhone,
        recipientAddress: effectiveRecipientAddress,
        recipientCity: effectiveRecipientCity,
        recipientKraPin: effectiveRecipientKraPin,
      },
      preparedItems
    );

    return {
      status: 'OK' as const,
      invoice,
      subtotal: totals.subtotal,
      taxAmount,
      grandTotal,
      balanceDue,
    };
  }

  static async deleteInvoice(invoiceId: string, tenantId: string | undefined, isSuper: boolean) {
    const filterTenantId = tenantId && !isSuper ? tenantId : null;
    const invoice = await InvoiceModel.findRawByIdAndTenant(invoiceId, filterTenantId);
    if (!invoice) return null;

    await InvoiceModel.deleteWithDependencies(invoiceId, invoice.quotation_id);
    return invoice;
  }

  static async initiateUnlockStk(params: {
    invoiceId: string;
    tenantId: string;
    userId?: string;
    phoneNumber: string;
  }) {
    const invoice = await InvoiceModel.findRawByIdAndTenant(params.invoiceId, params.tenantId);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }

    const result = await initiateDocumentUnlockStk({
      tenantId: params.tenantId,
      userId: params.userId,
      docType: 'INVOICE',
      docId: invoice.id,
      docNumber: invoice.invoice_number,
      phoneNumber: params.phoneNumber,
    });
    return { statusCode: result.success ? 200 : 400, payload: result };
  }

  static async checkUnlockStatus(invoiceId: string, tenantId: string) {
    return checkDocumentUnlockStatus({
      tenantId,
      docType: 'INVOICE',
      docId: invoiceId,
    });
  }

  static async confirmDocUnlock(params: { invoiceId: string; tenantId: string; mpesaCode: string }): Promise<{
    statusCode: number;
    payload: Record<string, any>;
    refCode?: string;
    amount?: number;
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    // A sandbox platform may unlock without a real M-Pesa code, but never on the live site.
    const isSandbox = settings.mpesaEnvironment !== 'production' && simulatedPaymentsAllowed();
    const rawCode = String(params.mpesaCode || '').trim().toUpperCase();

    if (!isSandbox || Boolean(rawCode)) {
      const c2bResult = await reconcilePlatformC2bForDocUnlock({
        tenantId: params.tenantId,
        docType: 'INVOICE',
        docId: params.invoiceId,
        transCode: rawCode,
        requiredAmount: Math.max(1, Math.round(settings.payPerInvoicePrice || 10)),
      });
      if (c2bResult.statusCode === 200) {
        return {
          statusCode: 200,
          refCode: rawCode,
          amount: settings.payPerInvoicePrice,
          payload: {
            ...c2bResult.payload,
            isPaid: true,
            receiptRef: rawCode,
          },
        };
      }
      return c2bResult;
    }

    const refCode = rawCode || `SANDBOX_${Date.now().toString(36).toUpperCase()}`;
    const unlocked = await markDocumentUnlocked({
      docType: 'INVOICE',
      docId: params.invoiceId,
      tenantId: params.tenantId,
      mpesaReceipt: refCode,
      amount: settings.payPerInvoicePrice,
    });

    if (!unlocked) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }

    return {
      statusCode: 200,
      refCode,
      amount: settings.payPerInvoicePrice,
      payload: {
        success: true,
        isPaid: true,
        receiptRef: refCode,
        message: 'Invoice unlocked! You can now download PDF, print, share, or edit contents.',
      },
    };
  }

  /**
   * Dispatch a manual payment reminder (Email, WhatsApp, or Both) for an invoice with its online payment link.
   */
  static async sendPaymentReminder(params: {
    user: any;
    tenantId?: string;
    invoiceId: string;
    /** 'none' = SMS only. */
    channel: 'email' | 'whatsapp' | 'both' | 'none';
    overrideEmail?: string;
    overridePhone?: string;
    sms?: boolean;
    /** The sender accepted the platform SMS charge for this send. */
    smsConsent?: boolean;
  }): Promise<{
    statusCode: number;
    payload: {
      success: boolean;
      message: string;
      email?: { attempted: boolean; sent: boolean; blockedByQuota?: boolean; error?: string };
      whatsapp?: { attempted: boolean; sent: boolean; blockedByQuota?: boolean; error?: string };
    };
  }> {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;
    const invoice = await InvoiceModel.findDetailById(params.invoiceId, filterTenantId, false);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found.' } };
    }

    if (params.user && isAssignedProjectsOnly(params.user)) {
      if (!invoice.project_id) {
        return { statusCode: 403, payload: { success: false, message: 'Access denied.' } };
      }
      const assigned = await ProjectModel.isUserAssignedToProject(invoice.project_id, params.user.id);
      if (!assigned) {
        return { statusCode: 403, payload: { success: false, message: 'Access denied.' } };
      }
    }

    const tenant = await TenantModel.findById(invoice.tenant_id);
    if (!tenant) {
      return { statusCode: 404, payload: { success: false, message: 'Organization not found.' } };
    }

    const recipientEmail = (params.overrideEmail || invoice.client_email || invoice.recipient_email || '').trim();
    const recipientPhone = (params.overridePhone || invoice.client_phone || invoice.recipient_phone || '').trim();
    const wantEmail = params.channel === 'email' || params.channel === 'both';
    const wantWhatsapp = params.channel === 'whatsapp' || params.channel === 'both';

    const problems: string[] = [];
    const targets: string[] = [];
    let smsSummary: { attempted: boolean; queued: boolean; cost?: number; error?: string; needsConsent?: boolean } | undefined;
    if (params.sms) {
      smsSummary = { attempted: true, queued: false };
      if (!recipientPhone) {
        smsSummary.error = 'No client phone number available.';
      } else {
        const baseUrl = (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
        const amountNum = parseFloat(String(invoice.balance_due || invoice.total_amount || 0));
        const smsRes = await SmsService.queueSms({
          tenantId: invoice.tenant_id,
          to: recipientPhone,
          message: SmsTemplates.invoiceReminder({
            tenantName: tenant.name,
            clientName: invoice.client_name || invoice.recipient_name || 'Client',
            invoiceNumber: invoice.invoice_number,
            amount: formatCurrency(amountNum, invoice.currency || tenant.defaultCurrency),
            dueDate: invoice.due_date
              ? new Date(invoice.due_date).toLocaleDateString('en-KE', { year: 'numeric', month: 'short', day: 'numeric' })
              : 'on receipt',
            paymentUrl: invoice.public_token ? `${baseUrl}/pay/${invoice.public_token}` : `${baseUrl}/invoices/${invoice.id}`,
            isOverdue: invoice.status === 'OVERDUE',
          }),
          eventType: 'MANUAL_INVOICE',
          entityType: 'INVOICE',
          entityId: invoice.id,
          requestedByUserId: params.user?.id || null,
          consent: Boolean(params.smsConsent),
        });
        smsSummary.queued = smsRes.queued;
        smsSummary.cost = smsRes.cost;
        smsSummary.error = smsRes.error;
        smsSummary.needsConsent = smsRes.needsConsent;
      }
      if (smsSummary.queued) {
        targets.push(
          `SMS (${recipientPhone})${smsSummary.cost ? ` - KES ${smsSummary.cost.toFixed(2)} will be billed` : ''}`
        );
      } else {
        problems.push(`SMS: ${smsSummary.error}`);
      }
    }
    if (wantEmail) {
      if (!recipientEmail) problems.push('Email: No client email address available.');
      else if (!isPlausibleEmail(recipientEmail)) problems.push('Email: The email address is not valid.');
      else targets.push(`Email (${recipientEmail})`);
    }
    if (wantWhatsapp) {
      if (!tenant.whatsappEnabled) problems.push('WhatsApp: WhatsApp notifications are disabled in Workspace Settings.');
      else if (!recipientPhone) problems.push('WhatsApp: No client phone number available.');
      else targets.push(`WhatsApp (${recipientPhone})`);
    }
    if (!targets.length) {
      return {
        statusCode: 400,
        payload: { success: false, message: problems.join(' ') || 'Could not dispatch reminder.', sms: smsSummary } as any,
      };
    }

    // Delivery (SMTP / WhatsApp API calls, with retries) runs on the background worker.
    const hasQueuedChannel = targets.some((t) => t.startsWith('Email') || t.startsWith('WhatsApp'));
    if (params.channel !== 'none' && hasQueuedChannel) await JobQueue.enqueue(
      'invoice.reminder',
      {
        invoiceId: invoice.id,
        tenantId: invoice.tenant_id,
        channel: params.channel,
        overrideEmail: params.overrideEmail,
        overridePhone: params.overridePhone,
        requestedByUserId: params.user?.id || null,
      },
      { dedupeKey: `invoice-reminder:${invoice.id}:${params.channel}` }
    );

    return {
      statusCode: 202,
      payload: {
        success: true,
        queued: true,
        message: `Payment reminder is being sent via ${targets.join(' and ')}.${problems.length ? ' Notice: ' + problems.join(' ') : ''}`,
        sms: smsSummary,
      } as any,
    };
  }

  /**
   * Worker side of sendPaymentReminder: renders and delivers the reminder.
   * Access was checked when the job was queued; the invoice is re-read scoped to its tenant.
   */
  static async deliverPaymentReminder(params: {
    invoiceId: string;
    tenantId: string;
    channel: 'email' | 'whatsapp' | 'both';
    overrideEmail?: string;
    overridePhone?: string;
  }): Promise<{
    statusCode: number;
    payload: {
      success: boolean;
      message: string;
      email?: { attempted: boolean; sent: boolean; blockedByQuota?: boolean; error?: string };
      whatsapp?: { attempted: boolean; sent: boolean; blockedByQuota?: boolean; error?: string };
    };
  }> {
    const invoice = await InvoiceModel.findDetailById(params.invoiceId, params.tenantId, false);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found.' } };
    }

    const effectiveTenantId = invoice.tenant_id;
    const tenant = await TenantModel.findById(effectiveTenantId);
    if (!tenant) {
      return { statusCode: 404, payload: { success: false, message: 'Organization not found.' } };
    }

    const baseUrl = (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
    const paymentUrl = invoice.public_token
      ? `${baseUrl}/pay/${invoice.public_token}`
      : `${baseUrl}/invoices/${invoice.id}`;

    const amountNum = parseFloat(String(invoice.balance_due || invoice.total_amount || 0));
    const amountFormatted = formatCurrency(amountNum, invoice.currency || tenant.defaultCurrency);
    const dueDateFormatted = invoice.due_date
      ? new Date(invoice.due_date).toLocaleDateString('en-KE', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : 'Upon Receipt';

    const recipientName = invoice.client_name || invoice.recipient_name || 'Valued Client';
    const recipientEmail = (params.overrideEmail || invoice.client_email || invoice.recipient_email || '').trim();
    const recipientPhone = (params.overridePhone || invoice.client_phone || invoice.recipient_phone || '').trim();

    const wantEmail = params.channel === 'email' || params.channel === 'both';
    const wantWhatsapp = params.channel === 'whatsapp' || params.channel === 'both';

    const emailOutcome = { attempted: false, sent: false, blockedByQuota: false, error: undefined as string | undefined };
    const waOutcome = { attempted: false, sent: false, blockedByQuota: false, error: undefined as string | undefined };

    if (wantEmail) {
      emailOutcome.attempted = true;
      if (!recipientEmail) {
        emailOutcome.error = 'No client email address available.';
      } else {
        const isPlatformEmail = tenant.emailProviderMode !== 'TENANT_CUSTOM';
        const html = emailService.generateInvoiceEmailHtml({
          tenantName: tenant.name,
          clientName: recipientName,
          invoiceNumber: invoice.invoice_number,
          totalAmountFormatted: amountFormatted,
          dueDateFormatted,
          paymentUrl,
          isPlatformManaged: isPlatformEmail,
          platformName: appConfig.appName,
          isReminder: true,
        });

        const res = await emailService.sendTenantEmail({
          tenantId: effectiveTenantId,
          eventType: 'MANUAL_INVOICE',
          entityType: 'INVOICE',
          entityId: invoice.id,
          to: recipientEmail,
          fromName: tenant.name,
          replyTo: tenant.email,
          subject: `Payment Reminder: Invoice ${invoice.invoice_number} from ${tenant.name} (${amountFormatted})`,
          html,
        });
        emailOutcome.sent = res.sent;
        emailOutcome.blockedByQuota = Boolean(res.blockedByQuota);
        emailOutcome.error = res.error;
      }
    }

    if (wantWhatsapp) {
      waOutcome.attempted = true;
      if (!tenant.whatsappEnabled) {
        waOutcome.error = 'WhatsApp notifications are disabled in Workspace Settings.';
      } else if (!recipientPhone) {
        waOutcome.error = 'No client phone number available.';
      } else {
        const res = await whatsappService.sendInvoiceReminder({
          tenantId: effectiveTenantId,
          tenantName: tenant.name,
          clientName: recipientName,
          clientPhone: recipientPhone,
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoice_number,
          amountFormatted,
          dueDateFormatted,
          paymentUrl,
          eventType: 'MANUAL_INVOICE',
          isOverdue: invoice.status === 'OVERDUE',
        });
        waOutcome.sent = res.sent;
        waOutcome.blockedByQuota = Boolean(res.blockedByQuota);
        waOutcome.error = res.error;
      }
    }

    const anySent = emailOutcome.sent || waOutcome.sent;
    if (anySent) {
      await NotificationModel.markInvoiceReminderSent(invoice.id);
    }

    const sentParts: string[] = [];
    if (emailOutcome.sent) sentParts.push(`Email (${recipientEmail})`);
    if (waOutcome.sent) sentParts.push(`WhatsApp (${recipientPhone})`);

    const errorParts: string[] = [];
    if (emailOutcome.attempted && !emailOutcome.sent && emailOutcome.error) {
      errorParts.push(`Email: ${emailOutcome.error}`);
    }
    if (waOutcome.attempted && !waOutcome.sent && waOutcome.error) {
      errorParts.push(`WhatsApp: ${waOutcome.error}`);
    }

    const message = anySent
      ? `Payment reminder sent via ${sentParts.join(' and ')}.${errorParts.length ? ' Notice: ' + errorParts.join(' ') : ''}`
      : errorParts.join(' ') || 'Could not dispatch reminder.';

    return {
      statusCode: anySent ? 200 : 400,
      payload: {
        success: anySent,
        message,
        email: emailOutcome,
        whatsapp: waOutcome,
      },
    };
  }

  /**
   * Build PDF payload for an individual completed payment receipt (with RBAC project scoping)
   */
  static async getPaymentReceiptPayload(params: {
    user: any;
    tenantId?: string;
    invoiceId: string;
    paymentId: string;
    templateOverride?: string;
    colorOverride?: string;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const built = await ReceiptService.buildPaymentReceiptPayload({
      invoiceId: params.invoiceId,
      paymentId: params.paymentId,
      tenantId: filterTenantId,
      templateOverride: params.templateOverride,
      colorOverride: params.colorOverride,
    });
    if (built.status !== 'OK') return built;

    if (params.user && isAssignedProjectsOnly(params.user)) {
      if (!built.invoice.project_id) return { status: 'FORBIDDEN' as const };
      const assigned = await ProjectModel.isUserAssignedToProject(built.invoice.project_id, params.user.id);
      if (!assigned) return { status: 'FORBIDDEN' as const };
    }

    return built;
  }

  /**
   * Build PDF payload for a Full / Completed Payment Receipt of a settled invoice (with RBAC project scoping)
   */
  static async getFullReceiptPayload(params: {
    user: any;
    tenantId?: string;
    invoiceId: string;
    templateOverride?: string;
    colorOverride?: string;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const built = await ReceiptService.buildFullInvoiceReceiptPayload({
      invoiceId: params.invoiceId,
      tenantId: filterTenantId,
      templateOverride: params.templateOverride,
      colorOverride: params.colorOverride,
    });
    if (built.status !== 'OK') return built;

    if (params.user && isAssignedProjectsOnly(params.user)) {
      if (!built.invoice.project_id) return { status: 'FORBIDDEN' as const };
      const assigned = await ProjectModel.isUserAssignedToProject(built.invoice.project_id, params.user.id);
      if (!assigned) return { status: 'FORBIDDEN' as const };
    }

    return built;
  }

  /**
   * Manually send/resend either an individual payment receipt or the full completed-payment receipt
   */
  static async sendReceiptManually(params: {
    user: any;
    tenantId?: string;
    invoiceId: string;
    paymentId?: string;
    channel: ReceiptChannel;
    overrideEmail?: string;
    overridePhone?: string;
    templateOverride?: string;
    colorOverride?: string;
  }): Promise<{ statusCode: number; payload: Record<string, any> }> {
    const built = params.paymentId
      ? await this.getPaymentReceiptPayload({
          user: params.user,
          tenantId: params.tenantId,
          invoiceId: params.invoiceId,
          paymentId: params.paymentId,
          templateOverride: params.templateOverride,
          colorOverride: params.colorOverride,
        })
      : await this.getFullReceiptPayload({
          user: params.user,
          tenantId: params.tenantId,
          invoiceId: params.invoiceId,
          templateOverride: params.templateOverride,
          colorOverride: params.colorOverride,
        });

    if (built.status === 'NOT_FOUND') {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found.' } };
    }
    if (built.status === 'FORBIDDEN') {
      return { statusCode: 403, payload: { success: false, message: 'Access denied.' } };
    }
    if (built.status === 'PAYMENT_NOT_FOUND') {
      return { statusCode: 404, payload: { success: false, message: 'Payment record not found.' } };
    }
    if (built.status === 'PAYMENT_NOT_COMPLETED') {
      return { statusCode: 400, payload: { success: false, message: 'Receipts can only be sent for completed payments.' } };
    }
    if (built.status === 'NOT_FULLY_PAID') {
      return { statusCode: 400, payload: { success: false, message: 'Invoice must be fully paid to send a full settlement receipt.' } };
    }

    const invoice = built.invoice;
    const channel = normalizeReceiptChannel(params.channel, 'EMAIL');
    const recipientEmail = (params.overrideEmail || invoice.client_email || invoice.recipient_email || '').trim();
    const recipientPhone = (params.overridePhone || invoice.client_phone || invoice.recipient_phone || '').trim();
    const targets: string[] = [];
    const problems: string[] = [];
    if (channel === 'EMAIL' || channel === 'BOTH') {
      if (!recipientEmail) problems.push('Email: No client email address available.');
      else if (!isPlausibleEmail(recipientEmail)) problems.push('Email: The email address is not valid.');
      else targets.push(`Email (${recipientEmail})`);
    }
    if (channel === 'WHATSAPP' || channel === 'BOTH') {
      if (!recipientPhone) problems.push('WhatsApp: No client WhatsApp phone number available.');
      else targets.push(`WhatsApp (${recipientPhone})`);
    }
    if (!targets.length) {
      return { statusCode: 400, payload: { success: false, message: problems.join(' ') || 'Could not dispatch receipt.' } };
    }

    // PDF rendering and delivery run on the background worker.
    await JobQueue.enqueue(
      'receipt.manual',
      {
        invoiceId: invoice.id,
        tenantId: invoice.tenant_id,
        paymentId: params.paymentId,
        channel,
        overrideEmail: params.overrideEmail,
        overridePhone: params.overridePhone,
        templateOverride: params.templateOverride,
        colorOverride: params.colorOverride,
        requestedByUserId: params.user?.id || null,
      },
      { dedupeKey: `receipt-manual:${invoice.id}:${params.paymentId || 'full'}:${channel}` }
    );

    const label = params.paymentId ? 'Payment receipt' : 'Final receipt';
    return {
      statusCode: 202,
      payload: {
        success: true,
        queued: true,
        receiptNumber: built.payload.receiptNumber,
        message: `${label} ${built.payload.receiptNumber} is being sent via ${targets.join(' and ')}.${problems.length ? ' Notice: ' + problems.join(' ') : ''}`,
      },
    };
  }

  /**
   * Worker side of sendReceiptManually: rebuilds the receipt scoped to its tenant,
   * renders the PDF and delivers it.
   */
  static async deliverReceiptManually(params: {
    invoiceId: string;
    tenantId: string;
    paymentId?: string;
    channel: ReceiptChannel;
    overrideEmail?: string;
    overridePhone?: string;
    templateOverride?: string;
    colorOverride?: string;
  }) {
    const built = params.paymentId
      ? await ReceiptService.buildPaymentReceiptPayload({
          invoiceId: params.invoiceId,
          paymentId: params.paymentId,
          tenantId: params.tenantId,
          templateOverride: params.templateOverride,
          colorOverride: params.colorOverride,
        })
      : await ReceiptService.buildFullInvoiceReceiptPayload({
          invoiceId: params.invoiceId,
          tenantId: params.tenantId,
          templateOverride: params.templateOverride,
          colorOverride: params.colorOverride,
        });
    if (built.status !== 'OK') {
      return { success: false, message: `Receipt could not be prepared (${built.status}).`, receiptNumber: undefined };
    }
    return ReceiptService.dispatchReceiptPayload({
      invoice: built.invoice,
      payload: built.payload,
      channel: params.channel,
      paymentId: params.paymentId,
      overrideEmail: params.overrideEmail,
      overridePhone: params.overridePhone,
      isManual: true,
    });
  }
}

export default InvoiceService;
