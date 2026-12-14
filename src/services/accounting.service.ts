// ══════════════════════════════════════════════════════════════════════
// Accounting & Tax Reports Service
// ══════════════════════════════════════════════════════════════════════

import { AccountingModel } from '../models/accounting.model';

export class AccountingService {
  static async getOverview(params: {
    isSuper: boolean;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit: number;
    offset: number;
  }) {
    const effectiveTenantId = params.tenantId && !params.isSuper ? params.tenantId : null;

    const data = await AccountingModel.getOverviewData({
      tenantId: effectiveTenantId,
      search: params.search,
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit,
      offset: params.offset,
    });

    const inv = data.invoicesSummary;
    const pay = data.paymentsSummary;
    const exp = data.expensesSummary;

    const totalInvoiced = parseFloat(inv.total_invoiced || 0);
    const totalCollected = parseFloat(pay.total_collected || 0);
    const totalReceivables = parseFloat(inv.total_receivables || 0);
    const totalExpenses = parseFloat(exp.total_expenses || 0);
    const outputVat = parseFloat(inv.total_output_vat || 0);
    const inputVat = parseFloat(exp.total_input_vat || 0);
    const netVatPayable = outputVat - inputVat;
    const netOperatingProfit = totalCollected - totalExpenses;
    const vatTaxableSales = parseFloat(inv.vat_taxable_sales || 0);
    const vatInvoiceCount = Number(inv.vat_invoice_count || 0);
    const exemptSales = parseFloat(inv.exempt_sales || 0);
    const exemptInvoiceCount = Number(inv.exempt_invoice_count || 0);
    const nonVatSales = parseFloat(inv.non_vat_sales || 0);
    const nonVatInvoiceCount = Number(inv.non_vat_invoice_count || 0);

    return {
      totalPayments: data.totalPayments,
      metrics: {
        totalInvoiced,
        totalCollected,
        totalReceivables,
        totalExpenses,
        outputVat,
        inputVat,
        netVatPayable,
        netOperatingProfit,
        vatTaxableSales,
        vatInvoiceCount,
        exemptSales,
        exemptInvoiceCount,
        nonVatSales,
        nonVatInvoiceCount,
        invoiceCount: inv.invoice_count,
        paymentCount: pay.payment_count,
        expenseCount: exp.expense_count,
      },
      methodBreakdown: data.methodBreakdown,
      recentPayments: data.recentPayments,
    };
  }
}

export default AccountingService;
