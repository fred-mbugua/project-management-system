// ══════════════════════════════════════════════════════════════════════
// Quotation Management Service
// Handles creation, listing, detail view, invoice conversion, synchronization, PDF & unlock
// ══════════════════════════════════════════════════════════════════════

import { QuotationModel } from '../models/quotation.model';
import { InvoiceModel } from '../models/invoice.model';
import { ClientModel } from '../models/client.model';
import { ProjectModel } from '../models/project.model';
import { TenantModel } from '../models/tenant.model';
import { ExpenseModel } from '../models/expense.model';
import { ExpenseService } from './expense.service';
import logger from '../utils/logger';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { QuotationStatus, TaxPricingMode, TaxType } from '../models/types';
import {
  calculateInvoiceTotals,
  getTaxRateForType,
  normalizePricingMode,
  normalizeTaxClassification,
  resolveDocumentTaxMeta,
  roundCurrency,
} from '../utils/taxCalculator';
import { isValidCurrencyCode, normalizeCurrencyCode } from '../utils/currencies';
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
import { simulatedPaymentsAllowed } from '../utils/paymentSimulation';

const quoteServiceLogger = logger.child('QuotationService');

function parseLineItems(body: Record<string, any>, taxType: TaxType, pricingMode: TaxPricingMode) {
  const taxRate = getTaxRateForType(taxType);

  const descriptions = Array.isArray(body.itemDescriptions)
    ? body.itemDescriptions
    : body.itemDescriptions
      ? [body.itemDescriptions]
      : body.itemDescription
        ? [body.itemDescription]
        : [];
  const quantities = Array.isArray(body.itemQuantities)
    ? body.itemQuantities
    : body.itemQuantities
      ? [body.itemQuantities]
      : body.itemQty
        ? [body.itemQty]
        : [];
  const unitPrices = Array.isArray(body.itemUnitPrices)
    ? body.itemUnitPrices
    : body.itemUnitPrices
      ? [body.itemUnitPrices]
      : body.itemPrice
        ? [body.itemPrice]
        : [];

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

  return { rawItems, taxRate, taxType, pricingMode };
}

export class QuotationService {
  static async listQuotations(params: {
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

    return QuotationModel.findPaginated({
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

  static async getNewFormData(params: { user: any; tenantId?: string; quotePrefix?: string }) {
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;

    const [clients, projects] = await Promise.all([
      ClientModel.findActiveForSelect(params.tenantId || null),
      ProjectModel.findActiveForSelect(params.tenantId || null, scopedUserId),
    ]);

    const quotationNumber = params.tenantId
      ? await generateNextDocNumber(params.tenantId, 'QUOTATION', params.quotePrefix)
      : `QUO-${new Date().getFullYear()}-0001`;

    return { clients, projects, quotationNumber };
  }

  static async createQuotation(params: {
    user: any;
    tenantId?: string;
    quotePrefix?: string;
    tenantDefaultCurrency?: string | null;
    requiresDocPayment: boolean;
    body: Record<string, any>;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    let tenantId = params.tenantId;
    if (!tenantId && isSuper) {
      tenantId = (await TenantModel.findFirstActiveId()) || undefined;
    }
    if (!tenantId) {
      return { status: 'LOGIN_REQUIRED' as const };
    }

    const { title, validUntil, notes, terms, includeVat, taxType: rawTaxType, pricingMode: rawPricingMode } = params.body;
    const resolvedRecipient = await resolveDocumentRecipient(tenantId, params.body);
    if (!resolvedRecipient.valid) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: resolvedRecipient.error || 'Please select a client or enter recipient details.',
      };
    }

    if (!validUntil) {
      return { status: 'VALIDATION_ERROR' as const, error: 'Valid until date is required.' };
    }

    const submittedQuoNum =
      typeof params.body.quotationNumber === 'string' ? params.body.quotationNumber.trim() : '';
    const quotationNumber =
      params.requiresDocPayment || !submittedQuoNum
        ? await generateNextDocNumber(tenantId, 'QUOTATION', params.quotePrefix)
        : submittedQuoNum;

    const projectId = await resolveOptionalProject(tenantId, params.body, resolvedRecipient.clientId);

    if (projectId && params.user && isAssignedProjectsOnly(params.user)) {
      const assigned = await ProjectModel.isUserAssignedToProject(projectId, params.user.id);
      if (!assigned) {
        return {
          status: 'VALIDATION_ERROR' as const,
          error: 'You can only create quotations for projects assigned to you.',
        };
      }
    }

    const taxType = normalizeTaxClassification(
      rawTaxType,
      rawTaxType === undefined && includeVat === undefined ? true : includeVat
    );
    const pricingMode = normalizePricingMode(rawPricingMode);
    const applyVat = taxType === TaxType.VAT_16;

    const { rawItems } = parseLineItems(params.body, taxType, pricingMode);
    if (rawItems.length === 0) {
      return {
        status: 'VALIDATION_ERROR' as const,
        error: 'At least one quotation line item is required.',
      };
    }

    const totals = calculateInvoiceTotals(rawItems, pricingMode);
    const taxAmount = totals.totalTax;
    const grandTotal = totals.grandTotal;

    const platformSettings = params.requiresDocPayment
      ? await PlatformPaymentSettingsModel.getSettings()
      : null;
    const docPaymentAmount =
      params.requiresDocPayment && platformSettings ? platformSettings.payPerQuotationPrice : null;

    const submittedCurrency = typeof params.body.currency === 'string' ? params.body.currency.trim().toUpperCase() : '';
    const currency = normalizeCurrencyCode(submittedCurrency || params.tenantDefaultCurrency);
    const shouldSaveDefaultCurrency =
      Boolean(submittedCurrency && isValidCurrencyCode(submittedCurrency)) &&
      (params.body.saveAsDefaultCurrency === '1' ||
        params.body.saveAsDefaultCurrency === 'true' ||
        params.body.saveAsDefaultCurrency === 'on' ||
        params.body.saveAsDefaultCurrency === true);

    const created = await QuotationModel.create({
      tenantId,
      clientId: resolvedRecipient.clientId,
      projectId: projectId || null,
      quotationNumber,
      title: title || 'Service Quotation',
      status: QuotationStatus.SENT,
      validUntil: new Date(validUntil),
      subtotal: totals.subtotal,
      taxAmount,
      totalAmount: grandTotal,
      currency,
      notes: notes || null,
      terms: terms || 'Valid for 30 days from date of issue.',
      includeVat: applyVat,
      taxType,
      pricingMode,
      recipientName: resolvedRecipient.recipientName,
      recipientEmail: resolvedRecipient.recipientEmail,
      recipientPhone: resolvedRecipient.recipientPhone,
      recipientAddress: resolvedRecipient.recipientAddress,
      recipientCity: resolvedRecipient.recipientCity,
      recipientKraPin: resolvedRecipient.recipientKraPin,
      requiresDocPayment: params.requiresDocPayment,
      docPaymentStatus: params.requiresDocPayment ? 'PENDING' : 'NOT_REQUIRED',
      docPaymentAmount,
      items: totals.calculatedItems.map((it, idx) => ({
        description: it.description,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        taxType: it.taxType,
        taxRate: it.taxRate,
        lineTax: it.taxAmount,
        lineTotal: it.lineTotal,
        sortOrder: idx + 1,
      })),
    });

    if (shouldSaveDefaultCurrency) {
      await TenantModel.setDefaultCurrency(tenantId, currency);
    }

    // Link project costs this quotation priced, so they are not offered again.
    if (projectId) {
      const refs = ExpenseService.parseCostRefs(params.body.costRefs);
      if (refs.expenseIds.length || refs.planIds.length) {
        try {
          await ExpenseModel.linkQuotationSources({
            quotationId: created.id,
            tenantId,
            projectId,
            expenseIds: refs.expenseIds,
            planIds: refs.planIds,
          });
        } catch (err: any) {
          // The quotation itself is saved; a missing link only means the cost is offered again.
          quoteServiceLogger.warn('Could not link quoted project costs', { quotationId: created.id, error: err?.message });
        }
      }
    }

    return {
      status: 'OK' as const,
      created,
      currency,
      quotationNumber,
      requiresDocPayment: params.requiresDocPayment,
      docPaymentAmount,
    };
  }

  static async getQuotationDetail(params: {
    user: any;
    tenantId?: string;
    quoteId: string;
    includePdfBranding?: boolean;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const [quotation, items] = await Promise.all([
      QuotationModel.findDetailById(params.quoteId, filterTenantId, Boolean(params.includePdfBranding)),
      QuotationModel.findItemsByQuotationId(params.quoteId),
    ]);

    if (!quotation) {
      return { status: 'NOT_FOUND' as const };
    }

    if (params.user && isAssignedProjectsOnly(params.user)) {
      if (!quotation.project_id) {
        return { status: 'FORBIDDEN' as const };
      }
      const assigned = await ProjectModel.isUserAssignedToProject(quotation.project_id, params.user.id);
      if (!assigned) {
        return { status: 'FORBIDDEN' as const };
      }
    }

    const platformSettings = await PlatformPaymentSettingsModel.getSettings();
    return { status: 'OK' as const, quotation, items, platformSettings };
  }

  static async convertToInvoice(params: {
    user: any;
    tenantId?: string;
    quoteId: string;
    invoicePrefix?: string;
    requiresDocPayment: boolean;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;

    const quotation = await QuotationModel.findRawByIdAndTenant(params.quoteId, filterTenantId);
    if (!quotation) {
      return { status: 'NOT_FOUND' as const };
    }

    if (quotation.converted_invoice_id) {
      return {
        status: 'ALREADY_CONVERTED' as const,
        convertedInvoiceId: quotation.converted_invoice_id,
      };
    }

    const items = await QuotationModel.findItemsByQuotationId(params.quoteId);
    const invoiceNumber = await generateNextDocNumber(
      quotation.tenant_id,
      'INVOICE',
      params.invoicePrefix
    );
    const platformSettings = params.requiresDocPayment
      ? await PlatformPaymentSettingsModel.getSettings()
      : null;
    const docPaymentAmount =
      params.requiresDocPayment && platformSettings ? platformSettings.payPerInvoicePrice : null;

    const quoteTaxMeta = resolveDocumentTaxMeta(quotation);
    const newInvoiceId = await InvoiceModel.createFromQuotation(
      quotation,
      invoiceNumber,
      {
        includeVat: quoteTaxMeta.isTaxableVat,
        taxType: quoteTaxMeta.taxType,
        pricingMode: quoteTaxMeta.pricingMode,
        requiresDocPayment: params.requiresDocPayment,
        docPaymentAmount,
      },
      items
    );

    await QuotationModel.markConverted(params.quoteId, newInvoiceId);

    return {
      status: 'OK' as const,
      newInvoiceId,
      invoiceNumber,
      requiresDocPayment: params.requiresDocPayment,
      docPaymentAmount,
    };
  }

  static buildPdfPayload(quote: any, items: any[], templateOverride?: string, colorOverride?: string) {
    const selectedTemplate = templateOverride || quote.template || quote.tenant_invoice_template || 'modern';
    const customColor = colorOverride || quote.custom_color || quote.tenant_primary_color || '#4F46E5';

    let displayFields: any = {};
    if (quote.tenant_display_fields) {
      try {
        displayFields =
          typeof quote.tenant_display_fields === 'string'
            ? JSON.parse(quote.tenant_display_fields)
            : quote.tenant_display_fields;
      } catch {}
    }

    return {
      type: 'quotation' as const,
      documentNumber: quote.quotation_number,
      title: quote.title,
      status: quote.status,
      issueDate: quote.created_at,
      dueDateOrValidUntil: quote.valid_until,
      dueDateLabel: 'Valid Until' as const,
      notes: quote.notes,
      terms: quote.terms,
      template: selectedTemplate,
      customColor,
      displayFields,
      includeVat: quote.include_vat !== false && parseFloat(quote.tax_amount || 0) > 0,
      taxType: quote.tax_type,
      pricingMode: quote.pricing_mode,
      subtotal: quote.subtotal,
      taxAmount: quote.tax_amount,
      discountAmount: quote.discount_amount,
      totalAmount: quote.total_amount,
      currency: normalizeCurrencyCode(quote.currency || quote.tenant_default_currency),
      tenant: {
        name: quote.tenant_name || 'Organization',
        email: quote.tenant_email,
        phone: quote.tenant_phone,
        address: quote.tenant_address,
        city: quote.tenant_city,
        country: quote.tenant_country,
        kraPin: quote.tenant_kra_pin,
        logoUrl: quote.tenant_logo_url,
        primaryColor: quote.tenant_primary_color,
        secondaryColor: quote.tenant_secondary_color,
        accentColor: quote.tenant_accent_color,
        bankDetails: quote.tenant_bank_details,
        paymentOptions: quote.tenant_payment_options,
        darajaShortcode: quote.tenant_daraja_shortcode,
        darajaShortcodeType: quote.tenant_daraja_shortcode_type,
      },
      client: {
        name: quote.client_name || 'Client',
        email: quote.client_email,
        phone: quote.client_phone,
        address: quote.client_address,
        city: quote.client_city,
        kraPin: quote.client_kra_pin,
      },
      project: quote.project_name ? { name: quote.project_name, code: quote.project_code } : null,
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

  static async getEditFormData(quoteId: string, tenantId: string | undefined, isSuper: boolean) {
    const filterTenantId = tenantId && !isSuper ? tenantId : null;
    const quotation = await QuotationModel.findRawByIdAndTenant(quoteId, filterTenantId);
    if (!quotation) return null;

    const [linkedInvoice, items, clients, projects] = await Promise.all([
      InvoiceModel.findLinkedToQuotation(quoteId, quotation.converted_invoice_id),
      QuotationModel.findItemsByQuotationId(quoteId),
      ClientModel.findForEditSelect(quotation.tenant_id),
      ProjectModel.findAllForTenantSelect(quotation.tenant_id),
    ]);

    return { quotation, linkedInvoice, items, clients, projects };
  }

  static async updateQuotation(params: {
    quoteId: string;
    tenantId?: string;
    isSuper: boolean;
    body: Record<string, any>;
    requirePayPerDocOnly?: boolean;
  }) {
    const filterTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;
    const quotation = await QuotationModel.findRawByIdAndTenant(params.quoteId, filterTenantId);
    if (!quotation) {
      return { status: 'NOT_FOUND' as const };
    }
    if (params.requirePayPerDocOnly && !quotation.requires_doc_payment) {
      return { status: 'SUBSCRIPTION_RESTRICTED' as const };
    }

    const { title, validUntil, terms, notes, includeVat, taxType: rawTaxType, pricingMode: rawPricingMode } = params.body;
    const taxType = normalizeTaxClassification(rawTaxType, includeVat);
    const pricingMode = normalizePricingMode(rawPricingMode);
    const applyVat = taxType === TaxType.VAT_16;
    const resolvedRecipient = await resolveDocumentRecipient(quotation.tenant_id, params.body);
    const effectiveClientId = resolvedRecipient.valid ? resolvedRecipient.clientId : quotation.client_id;
    const effectiveRecipientName = resolvedRecipient.valid ? resolvedRecipient.recipientName : quotation.recipient_name;
    const effectiveRecipientEmail = resolvedRecipient.valid ? resolvedRecipient.recipientEmail : quotation.recipient_email;
    const effectiveRecipientPhone = resolvedRecipient.valid ? resolvedRecipient.recipientPhone : quotation.recipient_phone;
    const effectiveRecipientAddress = resolvedRecipient.valid ? resolvedRecipient.recipientAddress : quotation.recipient_address;
    const effectiveRecipientCity = resolvedRecipient.valid ? resolvedRecipient.recipientCity : quotation.recipient_city;
    const effectiveRecipientKraPin = resolvedRecipient.valid ? resolvedRecipient.recipientKraPin : quotation.recipient_kra_pin;
    const effectiveProjectId = await resolveOptionalProject(quotation.tenant_id, params.body, effectiveClientId);

    const { rawItems } = parseLineItems(params.body, taxType, pricingMode);
    if (rawItems.length === 0) {
      return { status: 'VALIDATION_ERROR' as const, error: 'At least one line item is required.' };
    }

    const totals = calculateInvoiceTotals(rawItems, pricingMode);
    const taxAmount = totals.totalTax;
    const grandTotal = totals.grandTotal;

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

    const updatedCurrency = params.body.currency
      ? normalizeCurrencyCode(params.body.currency)
      : undefined;

    await QuotationModel.updateWithItems(
      params.quoteId,
      {
        clientId: effectiveClientId,
        projectId: effectiveProjectId,
        title: title || quotation.title,
        validUntil: validUntil ? new Date(validUntil) : quotation.valid_until,
        subtotal: totals.subtotal,
        taxAmount,
        totalAmount: grandTotal,
        terms: terms !== undefined ? terms : quotation.terms,
        notes: notes !== undefined ? notes : quotation.notes,
        includeVat: applyVat,
        taxType,
        pricingMode,
        currency: updatedCurrency,
        recipientName: effectiveRecipientName,
        recipientEmail: effectiveRecipientEmail,
        recipientPhone: effectiveRecipientPhone,
        recipientAddress: effectiveRecipientAddress,
        recipientCity: effectiveRecipientCity,
        recipientKraPin: effectiveRecipientKraPin,
      },
      preparedItems
    );

    const linkedInvoice = await InvoiceModel.findLinkedToQuotation(
      params.quoteId,
      quotation.converted_invoice_id
    );

    let syncedInvoice: { id: string; invoiceNumber: string; newBalance: number } | null = null;
    if (linkedInvoice) {
      const invPaid = parseFloat(linkedInvoice.amount_paid || 0);
      const newBalance = Math.max(0, roundCurrency(grandTotal - invPaid));
      const newStatus =
        newBalance <= 0 && invPaid > 0
          ? 'PAID'
          : invPaid > 0
            ? 'PARTIALLY_PAID'
            : linkedInvoice.status === 'PAID'
              ? 'PAID'
              : 'UNPAID';

      await InvoiceModel.syncFromQuotation(
        linkedInvoice.id,
        {
          clientId: effectiveClientId,
          projectId: effectiveProjectId,
          title: title || quotation.title,
          subtotal: totals.subtotal,
          taxAmount,
          totalAmount: grandTotal,
          balanceDue: newBalance,
          status: newStatus,
          includeVat: applyVat,
          taxType,
          pricingMode,
          currency: updatedCurrency,
          terms: terms !== undefined ? terms : quotation.terms,
          notes: notes !== undefined ? notes : quotation.notes,
          recipientName: effectiveRecipientName,
          recipientEmail: effectiveRecipientEmail,
          recipientPhone: effectiveRecipientPhone,
          recipientAddress: effectiveRecipientAddress,
          recipientCity: effectiveRecipientCity,
          recipientKraPin: effectiveRecipientKraPin,
        },
        preparedItems
      );

      syncedInvoice = {
        id: linkedInvoice.id,
        invoiceNumber: linkedInvoice.invoice_number,
        newBalance,
      };
    }

    return {
      status: 'OK' as const,
      quotation,
      subtotal: totals.subtotal,
      taxAmount,
      grandTotal,
      syncedInvoice,
    };
  }

  static async updateTax(
    quoteId: string,
    tenantId: string | undefined,
    isSuper: boolean,
    body?: Record<string, any>,
    requirePayPerDocOnly = false
  ) {
    const filterTenantId = tenantId && !isSuper ? tenantId : null;
    const quotation = await QuotationModel.findRawByIdAndTenant(quoteId, filterTenantId);
    if (!quotation) return null;
    if (requirePayPerDocOnly && !quotation.requires_doc_payment) {
      return { subscriptionRestricted: true as const };
    }

    const items = await QuotationModel.findItemsByQuotationId(quoteId);
    const currentMeta = resolveDocumentTaxMeta(quotation);

    const newTaxType = normalizeTaxClassification(body?.taxType ?? currentMeta.taxType, body?.includeVat);
    const newPricingMode = normalizePricingMode(body?.pricingMode ?? currentMeta.pricingMode);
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
      await QuotationModel.updateItemTax(
        items[i].id,
        newTaxType,
        newTaxRate,
        calcItem.taxAmount,
        calcItem.lineTotal
      );
    }

    const discountAmount = parseFloat(quotation.discount_amount || 0);
    const newSubtotal = totals.subtotal;
    const newTotalTax = totals.totalTax;
    const newTotalAmount = Math.max(0, roundCurrency(totals.grandTotal - discountAmount));

    await QuotationModel.updateTotalsAndTax(quoteId, filterTenantId, {
      subtotal: newSubtotal,
      taxAmount: newTotalTax,
      totalAmount: newTotalAmount,
      includeVat: newIncludeVat,
      taxType: newTaxType,
      pricingMode: newPricingMode,
    });

    // Sync linked invoice if quotation has been converted
    const linkedInvoice = await InvoiceModel.findLinkedToQuotation(
      quoteId,
      quotation.converted_invoice_id
    );
    let syncedInvoiceNumber: string | null = null;
    if (linkedInvoice) {
      const invPaid = parseFloat(linkedInvoice.amount_paid || 0);
      const newBalance = Math.max(0, roundCurrency(newTotalAmount - invPaid));
      const newStatus =
        newBalance <= 0 && invPaid > 0
          ? 'PAID'
          : invPaid > 0
            ? 'PARTIALLY_PAID'
            : linkedInvoice.status === 'PAID'
              ? 'PAID'
              : 'UNPAID';

      await InvoiceModel.syncFromQuotation(
        linkedInvoice.id,
        {
          clientId: linkedInvoice.client_id,
          projectId: linkedInvoice.project_id,
          title: linkedInvoice.title,
          subtotal: newSubtotal,
          taxAmount: newTotalTax,
          totalAmount: newTotalAmount,
          balanceDue: newBalance,
          status: newStatus,
          includeVat: newIncludeVat,
          taxType: newTaxType,
          pricingMode: newPricingMode,
          terms: linkedInvoice.terms,
          notes: linkedInvoice.notes,
          recipientName: linkedInvoice.recipient_name,
          recipientEmail: linkedInvoice.recipient_email,
          recipientPhone: linkedInvoice.recipient_phone,
          recipientAddress: linkedInvoice.recipient_address,
          recipientCity: linkedInvoice.recipient_city,
          recipientKraPin: linkedInvoice.recipient_kra_pin,
        },
        totals.calculatedItems.map((it, idx) => ({
          description: it.description,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          taxType: it.taxType,
          taxRate: it.taxRate,
          lineTotal: it.lineTotal,
          lineTax: it.taxAmount,
          sortOrder: idx + 1,
        }))
      );
      syncedInvoiceNumber = linkedInvoice.invoice_number;
    }

    return {
      quotation,
      newIncludeVat,
      newTaxType,
      newPricingMode,
      newTotalAmount,
      newTotalTax,
      syncedInvoiceNumber,
      taxMeta: resolveDocumentTaxMeta({
        taxType: newTaxType,
        pricingMode: newPricingMode,
        includeVat: newIncludeVat,
        taxAmount: newTotalTax,
      }),
    };
  }

  static async deleteQuotation(quoteId: string, tenantId: string | undefined, isSuper: boolean) {
    const filterTenantId = tenantId && !isSuper ? tenantId : null;
    const quotation = await QuotationModel.findRawByIdAndTenant(quoteId, filterTenantId);
    if (!quotation) {
      return { status: 'NOT_FOUND' as const };
    }

    const linkedInvoice = await InvoiceModel.findLinkedToQuotation(quoteId, quotation.converted_invoice_id);
    if (linkedInvoice) {
      return {
        status: 'HAS_INVOICE' as const,
        quotation,
        linkedInvoiceNumber: linkedInvoice.invoice_number,
      };
    }

    await QuotationModel.deleteWithItems(quoteId);
    return { status: 'OK' as const, quotation };
  }

  static async initiateUnlockStk(params: {
    quoteId: string;
    tenantId: string;
    userId?: string;
    phoneNumber: string;
  }) {
    const quote = await QuotationModel.findRawByIdAndTenant(params.quoteId, params.tenantId);
    if (!quote) {
      return { statusCode: 404, payload: { success: false, message: 'Quotation not found' } };
    }

    const result = await initiateDocumentUnlockStk({
      tenantId: params.tenantId,
      userId: params.userId,
      docType: 'QUOTATION',
      docId: quote.id,
      docNumber: quote.quotation_number,
      phoneNumber: params.phoneNumber,
    });

    return { statusCode: result.success ? 200 : 400, payload: result };
  }

  static async checkUnlockStatus(quoteId: string, tenantId: string) {
    return checkDocumentUnlockStatus({
      tenantId,
      docType: 'QUOTATION',
      docId: quoteId,
    });
  }

  static async confirmDocUnlock(params: { quoteId: string; tenantId: string; mpesaCode: string }): Promise<{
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
        docType: 'QUOTATION',
        docId: params.quoteId,
        transCode: rawCode,
        requiredAmount: Math.max(1, Math.round(settings.payPerQuotationPrice || 10)),
      });
      if (c2bResult.statusCode === 200) {
        return {
          statusCode: 200,
          refCode: rawCode,
          amount: settings.payPerQuotationPrice,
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
      docType: 'QUOTATION',
      docId: params.quoteId,
      tenantId: params.tenantId,
      mpesaReceipt: refCode,
      amount: settings.payPerQuotationPrice,
    });

    if (!unlocked) {
      return { statusCode: 404, payload: { success: false, message: 'Quotation not found' } };
    }

    return {
      statusCode: 200,
      refCode,
      amount: settings.payPerQuotationPrice,
      payload: {
        success: true,
        isPaid: true,
        receiptRef: refCode,
        message: 'Quotation unlocked! You can now download PDF, print, or edit contents.',
      },
    };
  }
}

export default QuotationService;
