// ══════════════════════════════════════════════════════════════════════
// High-Fidelity Multi-Template Document PDF Generation Service
// Renders exact HTML/CSS templates via headless Chrome / Edge
// with automatic high-fidelity fallback to native PDFKit generator
// ══════════════════════════════════════════════════════════════════════

import type { EtimsVerificationBlock } from '../utils/taxEinvoicing';
import PDFDocument from 'pdfkit';
import path from 'path';
import fs from 'fs';
import { execSync } from 'child_process';
import { PassThrough } from 'stream';
import axios from 'axios';
import puppeteer, { Browser } from 'puppeteer-core';
import { Response } from 'express';
import { resolveDocumentTaxMeta } from '../utils/taxCalculator';
import { formatCurrency, normalizeCurrencyCode } from '../utils/currencies';
import { TenantDisplayFields, TenantReceiptFields, TaxType } from '../models/types';
import logger from '../utils/logger';
import {
  resolveDocumentPaymentOptions,
  buildMpesaPaymentLine,
  paymentOptionHtmlToLines,
  paymentOptionHtmlToPlainText,
} from '../utils/paymentOptions';

const pdfLogger = logger.child('PdfService');

const ALLOWED_DOCUMENT_TEMPLATES = new Set([
  'modern',
  'corporate',
  'classic',
  'creative',
  'executive',
  'compact',
  'minimal',
  'bold',
]);

function sanitizeTemplateName(raw?: string | null): string {
  const cleaned = String(raw || 'modern').trim().toLowerCase();
  return ALLOWED_DOCUMENT_TEMPLATES.has(cleaned) ? cleaned : 'modern';
}

function sanitizeHexColor(raw?: string | null, fallback: string = '#4F46E5'): string {
  const cleaned = String(raw || '').trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(cleaned) ? cleaned : fallback;
}

function sanitizePdfFilenamePart(raw?: string | null, fallback: string = 'document'): string {
  const cleaned = String(raw || '').replace(/[^A-Za-z0-9._-]/g, '');
  return cleaned || fallback;
}

export interface DocumentPdfData {
  type: 'invoice' | 'quotation';
  documentNumber: string;
  title?: string;
  status: string;
  issueDate: Date | string;
  dueDateOrValidUntil: Date | string;
  dueDateLabel: 'Due Date' | 'Valid Until';
  notes?: string | null;
  terms?: string | null;
  template?: string;
  customColor?: string | null;
  displayFields?: TenantDisplayFields;
  subtotal: number | string;
  taxAmount: number | string;
  discountAmount?: number | string;
  totalAmount: number | string;
  amountPaid?: number | string;
  balanceDue?: number | string;
  currency?: string | null;
  includeVat?: boolean;
  taxType?: string | null;
  pricingMode?: string | null;
  etims?: EtimsVerificationBlock | null;
  tenant: {
    name: string;
    email?: string;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    country?: string | null;
    kraPin?: string | null;
    logoUrl?: string | null;
    primaryColor?: string;
    secondaryColor?: string;
    accentColor?: string;
    bankDetails?: string | null;
    paymentOptions?: unknown;
    darajaShortcode?: string | null;
    darajaShortcodeType?: string | null;
  };
  client: {
    name: string;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    kraPin?: string | null;
  };
  project?: {
    name: string;
    code: string;
  } | null;
  items: Array<{
    description: string;
    quantity: number | string;
    unitPrice: number | string;
    taxType?: string | null;
    taxRate?: number | string | null;
    lineTax?: number | string;
    lineTotal: number | string;
  }>;
}

export interface ReceiptPaymentHistoryItem {
  receiptNumber: string;
  paymentDate: Date | string;
  paymentMethod: string;
  paymentReference: string;
  amount: number | string;
  notes?: string | null;
}

export interface ReceiptPdfData {
  receiptNumber: string;
  receiptType?: 'PAYMENT' | 'FULL_SETTLEMENT';
  invoiceNumber: string;
  invoiceTitle?: string | null;
  currency?: string | null;
  template?: string | null;
  customColor?: string | null;
  paymentDate: Date | string;
  paymentMethod: string;
  paymentReference: string;
  paymentNotes?: string | null;
  amountPaid: number | string;
  totalPaidToDate?: number | string;
  totalInvoiceAmount: number | string;
  balanceDue: number | string;
  tenant: {
    name: string;
    email?: string;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    country?: string | null;
    kraPin?: string | null;
    logoUrl?: string | null;
    primaryColor?: string;
    secondaryColor?: string;
    accentColor?: string;
    bankDetails?: string | null;
    paymentOptions?: unknown;
    darajaShortcode?: string | null;
    darajaShortcodeType?: string | null;
  };
  client: {
    name: string;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    kraPin?: string | null;
  };
  project?: {
    name: string;
    code: string;
  } | null;
  items?: Array<{
    description: string;
    quantity: number | string;
    unitPrice: number | string;
    lineTotal: number | string;
  }>;
  paymentsHistory?: ReceiptPaymentHistoryItem[];
  receiptFields?: TenantReceiptFields;
}

export class PdfService {
  private browserInstance: Browser | null = null;
  private cachedCss: string | null = null;

  /**
   * Locate Chrome or Edge executable on host system
   */
  public findBrowserExecutable(): string | null {
    const candidatePaths = [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      process.env.CHROME_BIN,
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/chromium',
      '/snap/bin/chromium',
      '/usr/bin/chromium-headless',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe') : '',
    ].filter(Boolean) as string[];

    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        return p;
      }
    }

    try {
      const found = execSync('which google-chrome-stable || which google-chrome || which chromium-browser || which chromium', {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
      }).trim();
      if (found && fs.existsSync(found)) {
        return found;
      }
    } catch {}

    return null;
  }

  /**
   * Acquire or reuse a headless browser instance
   */
  private async getBrowser(): Promise<Browser | null> {
    if (this.browserInstance && this.browserInstance.connected) {
      return this.browserInstance;
    }

    const execPath = this.findBrowserExecutable();
    if (!execPath) {
      pdfLogger.warn('No Chrome/Edge executable found on system. Using template-faithful PDFKit engine.');
      return null;
    }

    try {
      this.browserInstance = await puppeteer.launch({
        executablePath: execPath,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--no-first-run',
          '--no-zygote',
        ],
      });

      this.browserInstance.on('disconnected', () => {
        this.browserInstance = null;
      });

      return this.browserInstance;
    } catch (err: any) {
      pdfLogger.warn('Failed to launch headless browser for PDF rendering', { error: err?.message });
      this.browserInstance = null;
      return null;
    }
  }

  /**
   * Run a callback against a fresh page of the shared headless browser.
   * Returns null when no browser is available on this host.
   */
  async withBrowserPage<T>(fn: (page: import('puppeteer-core').Page) => Promise<T>): Promise<T | null> {
    const browser = await this.getBrowser();
    if (!browser) return null;
    const page = await browser.newPage();
    try {
      // Exports render self-contained markup only: never let them reach the network
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const url = req.url();
        if (url.startsWith('data:') || url === 'about:blank') req.continue().catch(() => undefined);
        else req.abort().catch(() => undefined);
      });
      return await fn(page);
    } finally {
      await page.close().catch(() => {});
    }
  }

  /**
   * Retrieve embedded stylesheets to ensure identical styling in print
   */
  private getEmbeddedCss(): string {
    if (!this.cachedCss) {
      try {
        const appCssPath = path.join(process.cwd(), 'public/css/app.css');
        const compCssPath = path.join(process.cwd(), 'public/css/components.css');
        const appCss = fs.existsSync(appCssPath) ? fs.readFileSync(appCssPath, 'utf8') : '';
        const compCss = fs.existsSync(compCssPath) ? fs.readFileSync(compCssPath, 'utf8') : '';
        this.cachedCss = `${appCss}\n${compCss}`;
      } catch (err) {
        pdfLogger.error('Failed reading CSS files for document PDF embedding', { error: String(err) });
        this.cachedCss = '';
      }
    }
    return this.cachedCss;
  }

  /**
   * Convert logo URL into base64 Data URI for instant rendering
   */
  private async getLogoDataUri(logoUrl?: string | null): Promise<string | null> {
    if (!logoUrl) return null;

    try {
      if (logoUrl.startsWith('data:image')) {
        return logoUrl;
      }

      if (logoUrl.startsWith('http://') || logoUrl.startsWith('https://')) {
        const response = await axios.get(logoUrl, {
          responseType: 'arraybuffer',
          timeout: 4000,
        });
        const contentType = response.headers['content-type'] || 'image/png';
        const base64 = Buffer.from(response.data).toString('base64');
        return `data:${contentType};base64,${base64}`;
      } else {
        const cleanPath = logoUrl.startsWith('/') ? logoUrl.slice(1) : logoUrl;
        const fullPath = path.join(process.cwd(), 'public', cleanPath);
        if (fs.existsSync(fullPath)) {
          const ext = path.extname(fullPath).toLowerCase();
          const mime = ext === '.svg' ? 'image/svg+xml' : (ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png');
          const base64 = fs.readFileSync(fullPath).toString('base64');
          return `data:${mime};base64,${base64}`;
        }
      }
    } catch (err: any) {
      pdfLogger.warn('Could not load logo as data URI', { logoUrl, error: err.message });
    }
    return null;
  }

  /**
   * Sanitizes string by converting Windows CRLF to standard LF,
   * removing literal 'Ð' characters and non-printable control codes.
   */
  public cleanText(str: any): string {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\u00D0/g, '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  }

  private escapeHtml(str: any): string {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  private formatNumber(amount: any): string {
    const num = typeof amount === 'number' ? amount : parseFloat(String(amount)) || 0;
    return num.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  private formatDate(d: any): string {
    if (!d) return '';
    const dateObj = typeof d === 'string' ? new Date(d) : d;
    return isNaN(dateObj.getTime())
      ? String(d)
      : dateObj.toLocaleDateString('en-KE', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  /**
   * Generates the standalone HTML document representing the exact web sheet
   */
  public async generateDocumentHtml(data: DocumentPdfData): Promise<string> {
    const template = sanitizeTemplateName(data.template);
    const primaryColor = sanitizeHexColor(data.customColor || data.tenant?.primaryColor, '#4F46E5');
    const currencyCode = normalizeCurrencyCode(data.currency);
    const fmt = (val: any) => formatCurrency(val, currencyCode);
    const df: TenantDisplayFields = {
      showTenantPhone: true,
      showTenantEmail: true,
      showTenantAddress: true,
      showTenantKraPin: true,
      showClientPhone: true,
      showClientEmail: true,
      showClientAddress: true,
      showClientKraPin: true,
      showBankDetails: true,
      showPaymentTerms: true,
      showMpesaDetails: true,
      showTaxBreakdown: true,
      showDiscount: true,
      showProject: true,
      showNotes: true,
      showTerms: true,
      showEtimsQr: true,
      ...(data.displayFields || {}),
    };

    const taxMeta = resolveDocumentTaxMeta({
      taxType: data.taxType,
      pricingMode: data.pricingMode,
      includeVat: data.includeVat,
      taxAmount: data.taxAmount,
    });
    const isInvoice = data.type === 'invoice';
    const docTypeLabel = isInvoice
      ? (taxMeta.taxType === TaxType.NON_VAT ? 'Invoice' : 'Tax Invoice')
      : 'Commercial Quotation';
    const clientHeading = isInvoice ? 'Billed To:' : 'Estimate Prepared For:';
    const totalHeading = isInvoice ? 'Grand Total:' : 'Estimated Total:';

    const tenantName = this.escapeHtml(this.cleanText(data.tenant.name || 'Organization'));
    const clientName = this.escapeHtml(this.cleanText(data.client.name || 'Valued Client'));

    const logoDataUri = await this.getLogoDataUri(data.tenant.logoUrl);
    let logoHtml = '';
    if (logoDataUri) {
      logoHtml = `<div class="doc-logo-wrapper" style="margin-bottom: 12px;">
        <img src="${logoDataUri}" alt="${tenantName} Logo" class="doc-brand-logo" style="max-height: 60px; max-width: 220px; object-fit: contain;">
      </div>`;
    }

    const isPaid = data.status === 'PAID';
    const statusText = isInvoice ? (isPaid ? 'PAID' : 'UNPAID') : data.status;
    const statusBadgeClass = isInvoice
      ? (isPaid ? 'badge-success invoice-status-paid' : 'badge-danger invoice-status-unpaid')
      : (data.status === 'CONVERTED' ? 'badge-success' : (data.status === 'SENT' ? 'badge-info' : (data.status === 'REJECTED' ? 'badge-danger' : 'badge-subtle')));

    const statusBadge = `<span class="badge ${statusBadgeClass}" style="display: inline-flex; align-items: center; gap: 6px; font-weight: 800; letter-spacing: 0.08em; font-size: 11px; padding: 5px 12px; border-radius: 6px; text-transform: uppercase;">
      <span class="badge-dot" style="width: 7px; height: 7px; border-radius: 50%; display: inline-block; background-color: ${isInvoice ? (isPaid ? '#10b981' : '#ef4444') : '#64748b'};"></span>
      ${this.escapeHtml(statusText)}
    </span>`;

    const hasVat = taxMeta.isTaxableVat;
    const unitPriceColHeader = hasVat && taxMeta.isInclusive ? 'Unit Price (Tax Incl.)' : 'Unit Price';

    // Render table rows matching show.ejs
    let itemsRows = '';
    if (isInvoice) {
      // Invoices table: Item Description | Qty | Unit Price | VAT (16%) | Amount
      itemsRows = data.items.map((it) => {
        const qty = parseFloat(String(it.quantity)) || 1;
        const price = parseFloat(String(it.unitPrice)) || 0;
        const lineTax = (it.lineTax !== undefined && it.lineTax !== null)
          ? parseFloat(String(it.lineTax))
          : (hasVat ? (taxMeta.isInclusive ? (qty * price) - (qty * price / 1.16) : qty * price * 0.16) : 0);
        const lineTotal = (it.lineTotal !== undefined && it.lineTotal !== null)
          ? parseFloat(String(it.lineTotal))
          : (hasVat ? (taxMeta.isInclusive ? qty * price : qty * price * 1.16) : qty * price);

        return `<tr>
          <td><strong>${this.escapeHtml(this.cleanText(it.description))}</strong></td>
          <td class="text-center">${qty}</td>
          <td class="text-right">${fmt(price)}</td>
          ${(hasVat && df.showTaxBreakdown !== false) ? `<td class="text-right">${fmt(lineTax)}</td>` : ''}
          <td class="text-right font-semibold">${fmt(lineTotal)}</td>
        </tr>`;
      }).join('');
    } else {
      // Quotations table: # | Item & Service Description | Qty | Unit Price | Tax | Total
      itemsRows = data.items.map((it, idx) => {
        const qty = parseFloat(String(it.quantity)) || 1;
        const price = parseFloat(String(it.unitPrice)) || 0;
        const lineTotal = (it.lineTotal !== undefined && it.lineTotal !== null)
          ? parseFloat(String(it.lineTotal))
          : (hasVat ? (taxMeta.isInclusive ? qty * price : qty * price * 1.16) : qty * price);

        return `<tr>
          <td>${idx + 1}</td>
          <td><strong>${this.escapeHtml(this.cleanText(it.description))}</strong></td>
          <td class="text-right">${qty}</td>
          <td class="text-right">${fmt(price)}</td>
          ${df.showTaxBreakdown !== false ? `<td class="text-right"><span class="badge badge-subtle">${this.escapeHtml(taxMeta.shortLabel)}</span></td>` : ''}
          <td class="text-right font-bold">${fmt(lineTotal)}</td>
        </tr>`;
      }).join('');
    }

    const paymentOptions = resolveDocumentPaymentOptions({
      paymentOptions: data.tenant.paymentOptions,
      bankDetails: data.tenant.bankDetails,
      showPaymentOptions: df.showBankDetails !== false,
    });
    const mpesaLine = buildMpesaPaymentLine({
      shortcode: data.tenant.darajaShortcode,
      shortcodeType: data.tenant.darajaShortcodeType,
      reference: data.documentNumber,
      referenceLabel: isInvoice ? 'Account' : 'Reference',
      show: df.showMpesaDetails !== false,
    });
    const settlementHtml = (paymentOptions.length || mpesaLine) ? `
      <div class="invoice-settlement-card mb-6">
        <h4 class="invoice-settlement-title">
          <i class="uil uil-credit-card text-primary"></i>
          <span>Payment &amp; settlement details</span>
        </h4>
        <div class="invoice-settlement-grid">
          ${mpesaLine ? `
            <div class="settlement-grid-item">
              <span class="settlement-label">${this.escapeHtml(mpesaLine.title)}</span>
              <div class="settlement-value settlement-rich">
                ${mpesaLine.parts.map((p) => `<p>${this.escapeHtml(p.label)}: <strong style="white-space: nowrap;">${this.escapeHtml(p.value)}</strong></p>`).join('')}
              </div>
            </div>
          ` : ''}
          ${paymentOptions.map((opt) => `
            <div class="settlement-grid-item">
              ${opt.title ? `<span class="settlement-label">${this.escapeHtml(opt.title)}</span>` : ''}
              <div class="settlement-value settlement-rich">${opt.html}</div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : '';

    const cleanNotes = this.cleanText(data.notes);
    const cleanTerms = this.cleanText(data.terms);
    const hasNotes = df.showNotes !== false && cleanNotes;
    const hasTerms = df.showTerms !== false && cleanTerms;
    const notesHtml = (hasNotes || hasTerms) ? `
      <div class="invoice-notes-terms ${data.type}-notes-terms">
        ${hasNotes ? `<p class="mb-1" style="white-space: pre-line;"><strong>${isInvoice ? 'Notes:' : 'Scope Notes:'}</strong> ${this.escapeHtml(cleanNotes)}</p>` : ''}
        ${hasTerms ? `<p style="white-space: pre-line;"><strong>${isInvoice ? 'Terms:' : 'Quotation Terms &amp; Validity:'}</strong> ${this.escapeHtml(cleanTerms)}</p>` : ''}
      </div>
    ` : '';

    const etims = data.etims;
    const etimsHtml = (isInvoice && df.showEtimsQr !== false && etims) ? `
      <div class="invoice-etims-banner">
        <div class="invoice-etims-info">
          <div class="invoice-etims-title">Tax verification</div>
          ${etims.controlUnit || etims.receiptNo ? `<div class="invoice-etims-hash">CU invoice no.: ${this.escapeHtml([etims.controlUnit, etims.receiptNo].filter(Boolean).join('/'))}</div>` : ''}
          ${etims.internalData ? `<div class="invoice-etims-hash">Internal data: ${this.escapeHtml(etims.internalData)}</div>` : ''}
          <div class="invoice-etims-hash">Signature: ${this.escapeHtml(etims.signature)}</div>
          ${etims.signedAt ? `<div class="invoice-etims-hash">Signed: ${this.escapeHtml(etims.signedAt)}</div>` : ''}
        </div>
        ${etims.qrDataUrl ? `<div class="invoice-etims-badge"><img src="${etims.qrDataUrl}" alt="KRA verification QR" width="84" height="84"></div>` : ''}
      </div>
    ` : '';

    const projectBlockHtml = (df.showProject !== false && (data.project?.name || data.project?.code)) ? `
      <div class="invoice-party-col text-right">
        <h4 class="invoice-party-heading">Project:</h4>
        <p class="font-semibold text-primary">
          ${this.escapeHtml(data.project.name ? `${data.project.name} (${data.project.code})` : data.project.code)}
        </p>
      </div>
    ` : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${docTypeLabel} - ${this.escapeHtml(data.documentNumber)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="https://unicons.iconscout.com/release/v4.0.8/css/line.css">
  <style>
    ${this.getEmbeddedCss()}

    @page {
      size: A4 portrait;
      margin: 8mm 10mm;
    }
    *, *::before, *::after {
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
      box-sizing: border-box !important;
    }
    html, body {
      background: #ffffff !important;
      margin: 0 !important;
      padding: 0 !important;
      color: #0f172a !important;
      font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-variant-numeric: tabular-nums;
      font-size: 13px;
      width: 100% !important;
    }
    .document-sheet, .quotation-sheet, .invoice-sheet {
      box-shadow: none !important;
      max-width: 100% !important;
      width: 100% !important;
      margin: 0 auto !important;
      box-sizing: border-box !important;
      background: #ffffff !important;
    }

    /* Template Overrides */
    .template-modern .invoice-header-row,
    .template-modern .quotation-header-row {
      border-bottom: 2px solid var(--doc-accent) !important;
    }
    .template-modern .invoice-table th,
    .template-modern .quotation-table th {
      background: #f1f5f9 !important;
      border-bottom: 2px solid var(--doc-accent) !important;
      color: #475569 !important;
    }
    .template-modern .invoice-totals-box,
    .template-modern .quotation-totals-box {
      border-top: 3px solid var(--doc-accent) !important;
    }
    .template-modern .invoice-total-line-grand,
    .template-modern .quotation-total-line-grand {
      color: var(--doc-accent) !important;
    }

    .template-corporate {
      border: 1px solid #cbd5e1 !important;
      border-radius: 8px !important;
      padding: 0 !important;
      overflow: hidden !important;
    }
    .template-corporate .invoice-header-row,
    .template-corporate .quotation-header-row {
      background: var(--doc-accent) !important;
      color: #ffffff !important;
      padding: 24px 28px !important;
      margin-bottom: 20px !important;
      border-bottom: none !important;
    }
    .template-corporate .invoice-brand-block h2,
    .template-corporate .invoice-meta-block h3,
    .template-corporate .quotation-brand-block h2,
    .template-corporate .quotation-meta-block h3 {
      color: #ffffff !important;
    }
    .template-corporate .invoice-brand-block p,
    .template-corporate .invoice-meta-block p,
    .template-corporate .quotation-brand-block p,
    .template-corporate .quotation-meta-block p {
      color: rgba(255, 255, 255, 0.88) !important;
    }
    .template-corporate .invoice-parties-grid,
    .template-corporate .quotation-parties-grid,
    .template-corporate .invoice-table-wrapper,
    .template-corporate .quotation-table-wrapper,
    .template-corporate .invoice-totals-wrapper,
    .template-corporate .quotation-totals-wrapper,
    .template-corporate .invoice-etims-banner,
    .template-corporate .invoice-notes-terms,
    .template-corporate .quotation-notes-terms,
    .template-corporate .invoice-settlement-card {
      padding-left: 28px !important;
      padding-right: 28px !important;
    }
    .template-corporate .invoice-table th,
    .template-corporate .quotation-table th {
      background: var(--doc-accent) !important;
      color: #ffffff !important;
    }
    .template-corporate .invoice-totals-box,
    .template-corporate .quotation-totals-box {
      background: #f8fafc !important;
      border-left: 4px solid var(--doc-accent) !important;
    }

    .template-classic {
      border: 4px double var(--doc-accent) !important;
      border-radius: 0 !important;
      padding: 24px 28px !important;
    }
    .template-classic .invoice-header-row,
    .template-classic .quotation-header-row {
      border-bottom: 1.5px solid var(--doc-accent) !important;
      padding-bottom: 16px !important;
      margin-bottom: 20px !important;
    }
    .template-classic .invoice-brand-block h2,
    .template-classic .quotation-brand-block h2 {
      font-family: Georgia, 'Times New Roman', serif !important;
      letter-spacing: 0.04em !important;
      color: var(--doc-accent) !important;
      font-size: 20px !important;
    }
    .template-classic .invoice-meta-block h3,
    .template-classic .quotation-meta-block h3 {
      font-family: Georgia, 'Times New Roman', serif !important;
      font-size: 18px !important;
    }
    .template-classic .invoice-party-col,
    .template-classic .quotation-party-col {
      border: 1px solid #e2e8f0 !important;
      padding: 14px 18px !important;
      background: #f8fafc !important;
      border-radius: 4px !important;
    }
    .template-classic .invoice-party-name,
    .template-classic .quotation-party-name {
      font-family: Georgia, 'Times New Roman', serif !important;
    }
    .template-classic .invoice-table,
    .template-classic .quotation-table {
      border: 1px solid #e2e8f0 !important;
    }
    .template-classic .invoice-table th,
    .template-classic .quotation-table th {
      border: 1px solid #e2e8f0 !important;
      background: #f1f5f9 !important;
      color: #1e293b !important;
      font-family: Georgia, 'Times New Roman', serif !important;
    }
    .template-classic .invoice-table td,
    .template-classic .quotation-table td {
      border: 1px solid #e2e8f0 !important;
    }
    .template-classic .invoice-total-line-grand,
    .template-classic .quotation-total-line-grand {
      border-bottom: 3px double var(--doc-accent) !important;
      color: var(--doc-accent) !important;
      font-family: Georgia, 'Times New Roman', serif !important;
    }

    .template-creative {
      border-left: 10px solid var(--doc-accent) !important;
      border-radius: 12px !important;
      padding: 24px 28px !important;
    }
    .template-creative .invoice-brand-block h2,
    .template-creative .quotation-brand-block h2 {
      color: var(--doc-accent) !important;
    }
    .template-creative .invoice-table th,
    .template-creative .quotation-table th {
      background: rgba(232, 101, 10, 0.08) !important;
      color: var(--doc-accent) !important;
      border-bottom: 2px solid var(--doc-accent) !important;
    }
    .template-creative .invoice-totals-box,
    .template-creative .quotation-totals-box {
      border: 2px solid var(--doc-accent) !important;
      border-radius: 8px !important;
    }

    .template-executive {
      border: 2px solid var(--doc-accent) !important;
      border-radius: 12px !important;
      outline: 1px solid #cbd5e1 !important;
      outline-offset: -6px !important;
      padding: 24px 28px !important;
    }
    .template-executive .invoice-brand-block h2,
    .template-executive .quotation-brand-block h2 {
      font-family: Georgia, 'Times New Roman', serif !important;
      letter-spacing: 0.06em !important;
      color: var(--doc-accent) !important;
      text-transform: uppercase !important;
    }
    .template-executive .invoice-table th,
    .template-executive .quotation-table th {
      background: #1e293b !important;
      color: #f8fafc !important;
      font-family: Georgia, 'Times New Roman', serif !important;
    }
    .template-executive .invoice-totals-box,
    .template-executive .quotation-totals-box {
      border: 2px solid var(--doc-accent) !important;
    }

    .template-compact {
      border: 1px solid #e2e8f0 !important;
      padding: 16px 20px !important;
      font-family: 'IBM Plex Mono', Consolas, monospace !important;
      font-size: 11px !important;
    }
    .template-compact .invoice-table th,
    .template-compact .quotation-table th,
    .template-compact .invoice-table td,
    .template-compact .quotation-table td {
      border: 1px solid #e2e8f0 !important;
      padding: 6px 8px !important;
      font-size: 11px !important;
    }

    .template-minimal {
      border: none !important;
      box-shadow: none !important;
      padding: 16px 20px !important;
    }
    .template-minimal .invoice-table th,
    .template-minimal .quotation-table th {
      background: transparent !important;
      border-bottom: 2px solid #0f172a !important;
      color: #0f172a !important;
    }

    .template-bold {
      border: 1px solid #e2e8f0 !important;
      border-radius: 12px !important;
      overflow: hidden !important;
      padding: 0 !important;
    }
    .template-bold .invoice-header-row,
    .template-bold .quotation-header-row {
      background: var(--doc-accent) !important;
      color: #ffffff !important;
      padding: 24px 28px !important;
    }
    .template-bold .invoice-brand-block h2,
    .template-bold .invoice-brand-block p,
    .template-bold .invoice-meta-block h3,
    .template-bold .invoice-meta-block p,
    .template-bold .quotation-brand-block h2,
    .template-bold .quotation-brand-block p,
    .template-bold .quotation-meta-block h3,
    .template-bold .quotation-meta-block p {
      color: #ffffff !important;
    }
    .template-bold .invoice-parties-grid,
    .template-bold .quotation-parties-grid,
    .template-bold .invoice-table-wrapper,
    .template-bold .quotation-table-wrapper,
    .template-bold .invoice-totals-wrapper,
    .template-bold .quotation-totals-wrapper,
    .template-bold .invoice-etims-banner,
    .template-bold .invoice-notes-terms,
    .template-bold .quotation-notes-terms,
    .template-bold .invoice-settlement-card {
      padding-left: 28px !important;
      padding-right: 28px !important;
    }

    .invoice-header-row, .quotation-header-row {
      display: flex !important;
      justify-content: space-between !important;
      align-items: flex-start !important;
      gap: 20px !important;
    }
    .invoice-brand-block, .quotation-brand-block {
      flex: 1 1 auto !important;
    }
    .invoice-meta-block, .quotation-meta-block {
      flex: 0 0 auto !important;
      text-align: right !important;
      min-width: 200px !important;
    }
    .invoice-parties-grid, .quotation-parties-grid {
      display: flex !important;
      justify-content: space-between !important;
      gap: 24px !important;
      margin-bottom: 24px !important;
    }
    .invoice-party-col, .quotation-party-col {
      flex: 1 !important;
    }
    .invoice-table-wrapper, .quotation-table-wrapper {
      width: 100% !important;
      margin-bottom: 24px !important;
    }
    .invoice-table, .quotation-table {
      width: 100% !important;
      border-collapse: collapse !important;
    }
    .invoice-totals-wrapper, .quotation-totals-wrapper {
      display: flex !important;
      justify-content: flex-end !important;
      margin: 20px 0 !important;
    }
    .invoice-totals-box, .quotation-totals-box {
      min-width: 350px !important;
      max-width: 420px !important;
      background: #f8fafc !important;
      border-radius: 8px !important;
      padding: 16px 20px !important;
      border: 1px solid #e2e8f0 !important;
    }
    .invoice-total-line, .quotation-total-line {
      display: flex !important;
      justify-content: space-between !important;
      align-items: center !important;
      padding: 4px 0 !important;
      font-size: 13px !important;
    }
  </style>
</head>
<body>
  <div class="${data.type}-sheet document-sheet template-${template}" style="--doc-accent: ${primaryColor};">
    
    <!-- Header Row -->
    <div class="invoice-header-row ${data.type}-header-row">
      <div class="invoice-brand-block ${data.type}-brand-block">
        ${logoHtml}
        <h2>${tenantName}</h2>
        <div>
          ${df.showTenantAddress !== false ? `<p>${this.escapeHtml(this.cleanText([data.tenant.address, data.tenant.city, data.tenant.country].filter(Boolean).join(', ') || 'Nairobi, Kenya'))}</p>` : ''}
          ${df.showTenantEmail !== false && data.tenant.email ? `<p>Email: ${this.escapeHtml(data.tenant.email)}</p>` : ''}
          ${df.showTenantPhone !== false && data.tenant.phone ? `<p>Phone: ${this.escapeHtml(data.tenant.phone)}</p>` : ''}
          ${df.showTenantKraPin !== false && data.tenant.kraPin ? `<p><strong>Tax ID:</strong> ${this.escapeHtml(data.tenant.kraPin)}</p>` : ''}
        </div>
      </div>
      <div class="invoice-meta-block ${data.type}-meta-block">
        <div style="margin-bottom: 8px;">${statusBadge}</div>
        <h3>${this.escapeHtml(data.documentNumber)}</h3>
        <p>Issue Date: ${this.formatDate(data.issueDate)}</p>
        ${df.showPaymentTerms !== false && data.dueDateOrValidUntil ? `<p>${data.dueDateLabel}: ${this.formatDate(data.dueDateOrValidUntil)}</p>` : ''}
      </div>
    </div>

    <!-- Client / Bill To & Project Grid -->
    <div class="invoice-parties-grid ${data.type}-parties-grid">
      <div class="invoice-party-col ${data.type}-party-col">
        <h4 class="invoice-party-heading">${clientHeading}</h4>
        <h3 class="invoice-party-name">${clientName}</h3>
        <div class="invoice-party-details">
          ${df.showClientAddress !== false && data.client.address ? `<p>${this.escapeHtml(this.cleanText(data.client.address))}</p>` : ''}
          ${df.showClientAddress !== false && data.client.city ? `<p>${this.escapeHtml(this.cleanText(data.client.city))}</p>` : ''}
          ${df.showClientEmail !== false && data.client.email ? `<p>Email: ${this.escapeHtml(data.client.email)}</p>` : ''}
          ${df.showClientPhone !== false && data.client.phone ? `<p>Phone: ${this.escapeHtml(data.client.phone)}</p>` : ''}
          ${df.showClientKraPin !== false && data.client.kraPin ? `<p><strong>${isInvoice ? 'Client tax ID:' : 'PIN:'}</strong> ${this.escapeHtml(data.client.kraPin)}</p>` : ''}
        </div>
      </div>
      ${projectBlockHtml}
    </div>

    <!-- Items Table -->
    <div class="table-responsive invoice-table-wrapper ${data.type}-table-wrapper mb-6">
      <table class="invoice-table ${data.type}-table">
        <thead>
          ${isInvoice ? `
            <tr>
              <th>Item Description</th>
              <th class="text-center" style="width: 60px;">Qty</th>
              <th class="text-right" style="width: 135px;">${unitPriceColHeader}</th>
              ${(hasVat && df.showTaxBreakdown !== false) ? `<th class="text-right" style="width: 100px;">VAT (16%)</th>` : ''}
              <th class="text-right" style="width: 130px;">Amount</th>
            </tr>
          ` : `
            <tr>
              <th style="width: 35px;">#</th>
              <th>Item &amp; Service Description</th>
              <th class="text-right" style="width: 60px;">Qty</th>
              <th class="text-right" style="width: 135px;">${unitPriceColHeader}</th>
              ${df.showTaxBreakdown !== false ? `<th class="text-right" style="width: 105px;">Tax</th>` : ''}
              <th class="text-right" style="width: 130px;">Total (${this.escapeHtml(currencyCode)})</th>
            </tr>
          `}
        </thead>
        <tbody>
          ${itemsRows}
        </tbody>
      </table>
    </div>

    <!-- Totals Section -->
    <div class="invoice-totals-wrapper ${data.type}-totals-wrapper">
      <div class="invoice-totals-box ${data.type}-totals-box">
        <div class="invoice-total-line">
          <span>${hasVat && taxMeta.isInclusive ? 'Subtotal (Base / Excl. Tax):' : 'Subtotal (Net):'}</span>
          <span>${fmt(parseFloat(String(data.subtotal)) || 0)}</span>
        </div>
        ${df.showTaxBreakdown !== false ? `
          <div class="invoice-total-line${hasVat ? '' : ' text-muted'}">
            <span>${this.escapeHtml(taxMeta.summaryLineLabel)}</span>
            <span>${fmt(hasVat ? (parseFloat(String(data.taxAmount)) || 0) : 0)}</span>
          </div>
        ` : ''}
        ${(df.showTaxBreakdown !== false && hasVat) ? `
          <div class="invoice-total-line" style="font-size: 11px !important; color: #64748b !important;">
            <span>Pricing Mode:</span>
            <span>${this.escapeHtml(taxMeta.pricingModeLabel)}</span>
          </div>
        ` : ''}
        ${(df.showDiscount !== false && parseFloat(String(data.discountAmount || 0)) > 0) ? `
          <div class="invoice-total-line">
            <span>${isInvoice ? 'Discount:' : 'Special Discount:'}</span>
            <span>- ${fmt(parseFloat(String(data.discountAmount)) || 0)}</span>
          </div>
        ` : ''}
        <div class="invoice-total-line invoice-total-line-grand ${data.type}-total-line-grand">
          <span>${totalHeading}</span>
          <span>${fmt(parseFloat(String(data.totalAmount)) || 0)}</span>
        </div>
        ${isInvoice ? `
          <div class="invoice-total-line text-success font-medium">
            <span>Amount Paid:</span>
            <span>${fmt(parseFloat(String(data.amountPaid || 0)) || 0)}</span>
          </div>
          <div class="invoice-total-line invoice-total-line-balance">
            <span>Balance Due:</span>
            <span>${fmt(parseFloat(String(data.balanceDue ?? data.totalAmount)) || 0)}</span>
          </div>
        ` : ''}
      </div>
    </div>

    <!-- Settlement Details -->
    ${settlementHtml}

    <!-- Tax Verification Banner -->
    ${etimsHtml}

    <!-- Notes & Terms -->
    ${notesHtml}

  </div>
</body>
</html>`;
  }

  /**
   * Primary entrypoint: Stream PDF directly to Express response
   * Renders with headless Chrome/Edge to ensure exact fidelity with web templates,
   * with automatic high-fidelity fallback to native PDFKit generator.
   */
  async generateDocumentPdf(data: DocumentPdfData, res: Response): Promise<void> {
    const safeDocNum = sanitizePdfFilenamePart(data.documentNumber, 'document');
    const filename = `${data.type === 'invoice' ? 'Invoice' : 'Quotation'}-${safeDocNum}.pdf`;

    // 1. Try Headless Chrome/Edge rendering (100% exact copy of web templates)
    const browser = await this.getBrowser();
    if (browser) {
      try {
        const page = await browser.newPage();
        try {
          await page.setViewport({ width: 1200, height: 1600, deviceScaleFactor: 2 });
          const html = await this.generateDocumentHtml(data);
          await page.setContent(html, { waitUntil: 'load', timeout: 15000 }).catch(async () => {
            await page.setContent(html, { waitUntil: 'load' });
          });
          await page.evaluateHandle('document.fonts.ready').catch(() => {});
          const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: '0', right: '0', bottom: '0', left: '0' },
          });

          if (typeof res.setHeader === 'function') {
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
            res.setHeader('Content-Length', pdfBuffer.length);
          }

          if (typeof (res as any).end === 'function') {
            (res as any).end(pdfBuffer);
            return;
          }
        } finally {
          await page.close().catch(() => {});
        }
      } catch (chromeErr: any) {
        pdfLogger.warn('Headless browser PDF rendering failed. Falling back to native PDFKit.', {
          error: chromeErr?.message,
        });
      }
    }

    // 2. High-fidelity Fallback to PDFKit
    await this.generateDocumentPdfWithPdfKit(data, res);
  }

  /**
   * Generate Document PDF as a Buffer (for email attachment & background jobs)
   */
  async generateDocumentPdfBuffer(data: DocumentPdfData): Promise<Buffer> {
    const browser = await this.getBrowser();
    if (browser) {
      try {
        const page = await browser.newPage();
        try {
          await page.setViewport({ width: 1200, height: 1600, deviceScaleFactor: 2 });
          const html = await this.generateDocumentHtml(data);
          await page.setContent(html, { waitUntil: 'load', timeout: 15000 }).catch(async () => {
            await page.setContent(html, { waitUntil: 'load' });
          });
          await page.evaluateHandle('document.fonts.ready').catch(() => {});
          const pdfBytes = await page.pdf({
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: '0', right: '0', bottom: '0', left: '0' },
          });
          return Buffer.from(pdfBytes);
        } finally {
          await page.close().catch(() => {});
        }
      } catch (chromeErr: any) {
        pdfLogger.warn('Headless browser PDF buffer rendering failed. Falling back to native PDFKit.', {
          error: chromeErr?.message,
        });
      }
    }

    // Fallback: render using PDFKit into buffer
    return new Promise<Buffer>((resolve, reject) => {
      const passThrough = new PassThrough();
      const chunks: Buffer[] = [];
      passThrough.on('data', (c) => chunks.push(c));
      passThrough.on('end', () => resolve(Buffer.concat(chunks)));
      passThrough.on('error', reject);
      this.generateDocumentPdfWithPdfKit(data, passThrough as any).catch(reject);
    });
  }

  /**
   * Generates HTML for official payment receipt (individual payment or full invoice settlement)
   * Matches the selected invoice theme and brand color while honoring every tenant receiptFields toggle.
   */
  async generateReceiptHtml(data: ReceiptPdfData): Promise<string> {
    const rf: TenantReceiptFields = {
      showTenantLogo: true,
      showTenantAddress: true,
      showTenantEmail: true,
      showTenantPhone: true,
      showTenantKraPin: true,
      showClientEmail: true,
      showClientPhone: true,
      showClientAddress: true,
      showClientKraPin: true,
      showPaymentMethod: true,
      showMpesaRef: true,
      showBankDetails: true,
      showProject: true,
      showItemsBreakdown: true,
      showPaymentHistory: true,
      showBalanceSummary: true,
      showNotes: true,
      showWatermark: true,
      matchInvoiceTheme: true,
      receiptTemplate: 'match_invoice',
      receiptPrefix: 'REC',
      receiptFooterNote: 'Thank you for your payment. For any billing queries, contact our accounts department.',
      ...(data.receiptFields || {}),
    };

    const resolvedTemplate =
      rf.matchInvoiceTheme === false && rf.receiptTemplate && rf.receiptTemplate !== 'match_invoice'
        ? sanitizeTemplateName(rf.receiptTemplate)
        : sanitizeTemplateName(data.template || 'modern');
    const primaryColor = sanitizeHexColor(data.customColor || data.tenant.primaryColor, '#4F46E5');
    const currencyCode = normalizeCurrencyCode(data.currency);
    const fmt = (val: any) => formatCurrency(val, currencyCode);

    const isFullSettlement =
      data.receiptType === 'FULL_SETTLEMENT' ||
      (parseFloat(String(data.balanceDue ?? 0)) <= 0.01 && data.receiptType !== 'PAYMENT');
    const balanceNum = Math.max(0, parseFloat(String(data.balanceDue ?? 0)) || 0);
    const amountPaidNum = parseFloat(String(data.amountPaid ?? 0)) || 0;
    const totalInvoiceNum = parseFloat(String(data.totalInvoiceAmount ?? 0)) || 0;
    const totalPaidToDateNum =
      data.totalPaidToDate !== undefined && data.totalPaidToDate !== null
        ? parseFloat(String(data.totalPaidToDate)) || 0
        : (isFullSettlement ? Math.max(amountPaidNum, totalInvoiceNum) : amountPaidNum);

    const receiptBadgeLabel = isFullSettlement
      ? 'Official Full Payment Receipt'
      : 'Official Payment Receipt';
    const watermarkText = balanceNum <= 0.01 ? 'PAID IN FULL' : 'PAYMENT RECEIVED';
    const statusPillText = balanceNum <= 0.01 ? 'SETTLED IN FULL' : 'PARTIAL PAYMENT';
    const statusDotColor = balanceNum <= 0.01 ? '#10b981' : '#f59e0b';

    const tenantNameEsc = this.escapeHtml(this.cleanText(data.tenant.name || 'Organization'));
    const tenantAddressLine = [data.tenant.address, data.tenant.city, data.tenant.country]
      .filter((v) => v && String(v).trim())
      .join(', ');
    const clientAddressLine = [data.client.address, data.client.city]
      .filter((v) => v && String(v).trim())
      .join(', ');

    const logoDataUri = rf.showTenantLogo !== false ? await this.getLogoDataUri(data.tenant.logoUrl) : null;
    const logoHtml = logoDataUri
      ? `<div style="margin-bottom: 10px;">
           <img src="${logoDataUri}" alt="${tenantNameEsc} Logo" style="max-height: 56px; max-width: 210px; object-fit: contain;">
         </div>`
      : '';

    const itemsRows =
      rf.showItemsBreakdown !== false && Array.isArray(data.items) && data.items.length > 0
        ? data.items
            .map(
              (it, idx) => `
          <tr>
            <td style="width: 34px; text-align: center;">${idx + 1}</td>
            <td><strong>${this.escapeHtml(this.cleanText(it.description))}</strong></td>
            <td style="text-align: right; width: 60px;">${this.escapeHtml(String(it.quantity))}</td>
            <td style="text-align: right; width: 125px;">${fmt(parseFloat(String(it.unitPrice)) || 0)}</td>
            <td style="text-align: right; width: 135px; font-weight: 700;">${fmt(parseFloat(String(it.lineTotal)) || 0)}</td>
          </tr>`
            )
            .join('')
        : '';

    const historyRows =
      rf.showPaymentHistory !== false &&
      Array.isArray(data.paymentsHistory) &&
      data.paymentsHistory.length > 0
        ? data.paymentsHistory
            .map(
              (p, idx) => `
          <tr>
            <td style="width: 34px; text-align: center;">${idx + 1}</td>
            <td>${this.escapeHtml(this.formatDate(p.paymentDate))}</td>
            <td><strong>${this.escapeHtml(this.cleanText(p.receiptNumber))}</strong></td>
            ${rf.showPaymentMethod !== false ? `<td>${this.escapeHtml(this.cleanText(p.paymentMethod))}</td>` : ''}
            ${rf.showMpesaRef !== false ? `<td>${this.escapeHtml(this.cleanText(p.paymentReference || '—'))}</td>` : ''}
            <td style="text-align: right; font-weight: 700;">${fmt(parseFloat(String(p.amount)) || 0)}</td>
          </tr>`
            )
            .join('')
        : '';

    const receiptPaymentOptions = resolveDocumentPaymentOptions({
      paymentOptions: data.tenant.paymentOptions,
      bankDetails: data.tenant.bankDetails,
      showPaymentOptions: rf.showBankDetails !== false,
    });
    const receiptMpesaLine = buildMpesaPaymentLine({
      shortcode: data.tenant.darajaShortcode,
      shortcodeType: data.tenant.darajaShortcodeType,
      show: rf.showMpesaRef !== false,
    });
    const hasSettlementInfo = receiptPaymentOptions.length > 0 || Boolean(receiptMpesaLine);

    const cleanNotes = this.cleanText(data.paymentNotes);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${this.escapeHtml(receiptBadgeLabel)} - ${this.escapeHtml(data.receiptNumber)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    @page {
      size: A4 portrait;
      margin: 10mm 12mm;
    }
    *, *::before, *::after {
      box-sizing: border-box !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      background: #ffffff !important;
      color: #0f172a !important;
      font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-variant-numeric: tabular-nums;
      font-size: 13px;
      margin: 0;
      padding: 0;
    }
    .receipt-sheet {
      --doc-accent: ${primaryColor};
      background: #ffffff;
      position: relative;
      padding: 26px 30px;
      border-radius: 10px;
      border: 1px solid #e2e8f0;
    }
    .receipt-body {
      padding: 0;
    }
    .receipt-watermark {
      position: absolute;
      right: 30px;
      top: 132px;
      border: 2px dashed ${balanceNum <= 0.01 ? '#059669' : '#d97706'};
      border-radius: 8px;
      padding: 6px 16px;
      color: ${balanceNum <= 0.01 ? '#059669' : '#b45309'};
      font-weight: 800;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      transform: rotate(-6deg);
      opacity: 0.85;
      background: ${balanceNum <= 0.01 ? 'rgba(209, 250, 229, 0.45)' : 'rgba(254, 243, 199, 0.55)'};
      z-index: 2;
    }
    .receipt-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid var(--doc-accent);
      padding-bottom: 18px;
      margin-bottom: 22px;
      gap: 20px;
    }
    .receipt-brand {
      flex: 1 1 auto;
    }
    .receipt-brand h2 {
      font-size: 21px;
      font-weight: 800;
      color: var(--doc-accent);
      margin: 0 0 6px 0;
    }
    .receipt-brand p {
      margin: 2px 0;
      font-size: 12px;
      color: #475569;
    }
    .receipt-meta {
      flex: 0 0 auto;
      text-align: right;
      min-width: 220px;
    }
    .receipt-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: ${balanceNum <= 0.01 ? '#d1fae5' : '#fef3c7'};
      color: ${balanceNum <= 0.01 ? '#065f46' : '#92400e'};
      font-weight: 800;
      font-size: 10.5px;
      padding: 4px 11px;
      border-radius: 6px;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      margin-bottom: 8px;
    }
    .receipt-badge-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: ${statusDotColor};
      display: inline-block;
    }
    .receipt-meta h3 {
      font-size: 18px;
      font-weight: 800;
      color: #0f172a;
      margin: 0 0 4px 0;
    }
    .receipt-meta p {
      margin: 2px 0;
      font-size: 12px;
      color: #475569;
    }
    .payment-summary-box {
      background: #f8fafc;
      border: 1.5px solid #cbd5e1;
      border-left: 5px solid var(--doc-accent);
      border-radius: 8px;
      padding: 15px 18px;
      margin-bottom: 22px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }
    .summary-item {
      flex: 1 1 150px;
    }
    .summary-item-label {
      font-size: 10.5px;
      font-weight: 700;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .summary-item-val {
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
      margin-top: 4px;
      word-break: break-word;
    }
    .summary-item-val.amount-highlight {
      font-size: 18px;
      color: var(--doc-accent);
    }
    .receipt-parties-grid {
      display: flex;
      gap: 20px;
      margin-bottom: 22px;
    }
    .receipt-card {
      flex: 1;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 14px 16px;
    }
    .receipt-card-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #64748b;
      margin-bottom: 6px;
    }
    .receipt-card-name {
      font-size: 15px;
      font-weight: 700;
      color: #0f172a;
      margin-bottom: 4px;
    }
    .receipt-payment-option { margin-top: 4px; }
    .receipt-payment-option p { margin: 1px 0; }
    .receipt-payment-option ul, .receipt-payment-option ol { margin: 1px 0; padding-left: 14px; }
    .receipt-card p {
      margin: 2px 0;
      font-size: 12px;
      color: #334155;
      white-space: pre-line;
    }
    .receipt-section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #475569;
      margin: 0 0 8px 0;
    }
    .receipt-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 20px;
    }
    .receipt-table th {
      background: #f1f5f9;
      border-bottom: 2px solid var(--doc-accent);
      padding: 9px 10px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      color: #475569;
      letter-spacing: 0.04em;
      text-align: left;
    }
    .receipt-table td {
      border-bottom: 1px solid #e2e8f0;
      padding: 9px 10px;
      font-size: 12px;
      color: #1e293b;
    }
    .receipt-totals-area {
      display: flex;
      justify-content: flex-end;
      margin-bottom: 20px;
    }
    .receipt-totals-box {
      min-width: 340px;
      max-width: 420px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-top: 3px solid var(--doc-accent);
      border-radius: 8px;
      padding: 15px 18px;
    }
    .receipt-totals-row {
      display: flex;
      justify-content: space-between;
      font-size: 12.5px;
      color: #475569;
      margin-bottom: 7px;
    }
    .receipt-totals-row.grand {
      border-top: 1.5px solid #cbd5e1;
      padding-top: 8px;
      margin-top: 8px;
      font-size: 15px;
      font-weight: 800;
      color: var(--doc-accent);
    }
    .receipt-notes-box {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 12px 15px;
      margin-bottom: 18px;
      font-size: 12px;
      color: #334155;
      white-space: pre-line;
    }
    .receipt-footer {
      border-top: 1px solid #e2e8f0;
      padding-top: 14px;
      margin-top: 18px;
      font-size: 11px;
      color: #64748b;
      text-align: center;
    }

    /* ── Matching All 8 Invoice Themes ── */
    .template-corporate {
      border: 1px solid #cbd5e1 !important;
      border-radius: 8px !important;
      padding: 0 !important;
      overflow: hidden !important;
    }
    .template-corporate .receipt-header {
      background: var(--doc-accent) !important;
      color: #ffffff !important;
      padding: 24px 28px !important;
      margin-bottom: 22px !important;
      border-bottom: none !important;
    }
    .template-corporate .receipt-brand h2,
    .template-corporate .receipt-meta h3 {
      color: #ffffff !important;
    }
    .template-corporate .receipt-brand p,
    .template-corporate .receipt-meta p {
      color: rgba(255, 255, 255, 0.9) !important;
    }
    .template-corporate .receipt-body {
      padding: 0 28px 26px 28px !important;
    }
    .template-corporate .receipt-table th {
      background: var(--doc-accent) !important;
      color: #ffffff !important;
      border-bottom: none !important;
    }
    .template-corporate .receipt-totals-box {
      border-top: 1px solid #e2e8f0 !important;
      border-left: 4px solid var(--doc-accent) !important;
    }

    .template-bold {
      border: 1px solid #e2e8f0 !important;
      border-radius: 12px !important;
      padding: 0 !important;
      overflow: hidden !important;
    }
    .template-bold .receipt-header {
      background: var(--doc-accent) !important;
      color: #ffffff !important;
      padding: 26px 28px !important;
      margin-bottom: 22px !important;
      border-bottom: none !important;
    }
    .template-bold .receipt-brand h2,
    .template-bold .receipt-brand p,
    .template-bold .receipt-meta h3,
    .template-bold .receipt-meta p {
      color: #ffffff !important;
    }
    .template-bold .receipt-body {
      padding: 0 28px 26px 28px !important;
    }
    .template-bold .receipt-table th {
      background: rgba(15, 23, 42, 0.06) !important;
      color: var(--doc-accent) !important;
      border-bottom: 2px solid var(--doc-accent) !important;
    }

    .template-classic {
      border: 4px double var(--doc-accent) !important;
      border-radius: 0 !important;
      padding: 24px 28px !important;
    }
    .template-classic .receipt-brand h2,
    .template-classic .receipt-meta h3,
    .template-classic .receipt-card-name,
    .template-classic .receipt-table th,
    .template-classic .receipt-totals-row.grand {
      font-family: Georgia, 'Times New Roman', serif !important;
    }
    .template-classic .receipt-table th,
    .template-classic .receipt-table td {
      border: 1px solid #cbd5e1 !important;
    }
    .template-classic .receipt-totals-row.grand {
      border-bottom: 3px double var(--doc-accent) !important;
      padding-bottom: 6px !important;
    }

    .template-creative {
      border: 1px solid #e2e8f0 !important;
      border-left: 10px solid var(--doc-accent) !important;
      border-radius: 12px !important;
      padding: 24px 28px !important;
    }
    .template-creative .receipt-table th {
      background: #f8fafc !important;
      color: var(--doc-accent) !important;
      border-bottom: 2px solid var(--doc-accent) !important;
    }
    .template-creative .receipt-totals-box {
      border: 2px solid var(--doc-accent) !important;
    }

    .template-executive {
      border: 2px solid var(--doc-accent) !important;
      border-radius: 10px !important;
      outline: 1px solid #cbd5e1 !important;
      outline-offset: -6px !important;
      padding: 26px 30px !important;
    }
    .template-executive .receipt-brand h2 {
      font-family: Georgia, 'Times New Roman', serif !important;
      letter-spacing: 0.05em !important;
      text-transform: uppercase !important;
    }
    .template-executive .receipt-table th {
      background: #1e293b !important;
      color: #f8fafc !important;
      font-family: Georgia, 'Times New Roman', serif !important;
      border-bottom: none !important;
    }
    .template-executive .receipt-totals-box {
      border: 2px solid var(--doc-accent) !important;
    }

    .template-compact {
      border: 1px solid #e2e8f0 !important;
      padding: 16px 20px !important;
      font-family: 'IBM Plex Mono', Consolas, monospace !important;
      font-size: 11px !important;
    }
    .template-compact .receipt-table th,
    .template-compact .receipt-table td {
      border: 1px solid #e2e8f0 !important;
      padding: 6px 8px !important;
      font-size: 11px !important;
    }

    .template-minimal {
      border: none !important;
      padding: 16px 20px !important;
    }
    .template-minimal .receipt-header {
      border-bottom: 1.5px solid #0f172a !important;
    }
    .template-minimal .receipt-table th {
      background: transparent !important;
      border-bottom: 2px solid #0f172a !important;
      color: #0f172a !important;
    }
    .template-minimal .receipt-totals-box {
      background: transparent !important;
      border: 1px solid #e2e8f0 !important;
      border-top: 2px solid #0f172a !important;
    }
  </style>
</head>
<body>
  <div class="receipt-sheet template-${resolvedTemplate}">
    ${rf.showWatermark !== false ? `<div class="receipt-watermark">${this.escapeHtml(watermarkText)}</div>` : ''}

    <!-- Header Row carrying Tenant Information -->
    <div class="receipt-header">
      <div class="receipt-brand">
        ${logoHtml}
        <h2>${tenantNameEsc}</h2>
        ${rf.showTenantAddress !== false && tenantAddressLine ? `<p>${this.escapeHtml(this.cleanText(tenantAddressLine))}</p>` : ''}
        ${rf.showTenantEmail !== false && data.tenant.email ? `<p>Email: ${this.escapeHtml(data.tenant.email)}</p>` : ''}
        ${rf.showTenantPhone !== false && data.tenant.phone ? `<p>Phone: ${this.escapeHtml(data.tenant.phone)}</p>` : ''}
        ${rf.showTenantKraPin !== false && data.tenant.kraPin ? `<p><strong>Tax ID:</strong> ${this.escapeHtml(data.tenant.kraPin)}</p>` : ''}
      </div>
      <div class="receipt-meta">
        <span class="receipt-badge">
          <span class="receipt-badge-dot"></span>
          <span>${this.escapeHtml(receiptBadgeLabel)}</span>
        </span>
        <h3>${this.escapeHtml(data.receiptNumber)}</h3>
        <p>Invoice Ref: <strong>${this.escapeHtml(data.invoiceNumber)}</strong></p>
        <p>${isFullSettlement ? 'Settlement Date:' : 'Payment Date:'} ${this.formatDate(data.paymentDate)}</p>
        <p>Status: <strong>${this.escapeHtml(statusPillText)}</strong></p>
        ${rf.showProject !== false && data.project?.code ? `<p>Project: <strong>${this.escapeHtml(data.project.name ? `${data.project.name} (${data.project.code})` : data.project.code)}</strong></p>` : ''}
      </div>
    </div>

    <div class="receipt-body">
      <!-- Payment Transaction Banner -->
      <div class="payment-summary-box">
        <div class="summary-item">
          <div class="summary-item-label">${isFullSettlement ? 'Total Amount Settled' : 'Amount Received'}</div>
          <div class="summary-item-val amount-highlight">${fmt(amountPaidNum)}</div>
        </div>
        ${rf.showPaymentMethod !== false ? `
          <div class="summary-item">
            <div class="summary-item-label">Payment Method</div>
            <div class="summary-item-val">${this.escapeHtml(this.cleanText(data.paymentMethod))}</div>
          </div>
        ` : ''}
        ${rf.showMpesaRef !== false ? `
          <div class="summary-item">
            <div class="summary-item-label">Transaction Reference</div>
            <div class="summary-item-val">${this.escapeHtml(this.cleanText(data.paymentReference || 'SETTLED'))}</div>
          </div>
        ` : ''}
      </div>

      <!-- Client / Payer & Settlement Details -->
      <div class="receipt-parties-grid">
        <div class="receipt-card">
          <div class="receipt-card-title">Received From (Client)</div>
          <div class="receipt-card-name">${this.escapeHtml(this.cleanText(data.client.name || 'Valued Client'))}</div>
          ${rf.showClientAddress !== false && clientAddressLine ? `<p>${this.escapeHtml(this.cleanText(clientAddressLine))}</p>` : ''}
          ${rf.showClientEmail !== false && data.client.email ? `<p>Email: ${this.escapeHtml(data.client.email)}</p>` : ''}
          ${rf.showClientPhone !== false && data.client.phone ? `<p>Phone: ${this.escapeHtml(data.client.phone)}</p>` : ''}
          ${rf.showClientKraPin !== false && data.client.kraPin ? `<p><strong>Tax ID:</strong> ${this.escapeHtml(data.client.kraPin)}</p>` : ''}
        </div>
        ${hasSettlementInfo ? `
          <div class="receipt-card">
            <div class="receipt-card-title">Payment account details</div>
            ${receiptMpesaLine ? `<p><strong>${this.escapeHtml(receiptMpesaLine.title)}:</strong> ${this.escapeHtml(receiptMpesaLine.parts[0].value)}</p>` : ''}
            ${receiptPaymentOptions.map((opt) => `<div class="receipt-payment-option">${opt.title ? `<p><strong>${this.escapeHtml(opt.title)}</strong></p>` : ''}${opt.html}</div>`).join('')}
          </div>
        ` : ''}
      </div>

      <!-- Payment Installments History (shown on Full Receipts or when multiple payments exist) -->
      ${historyRows ? `
        <h4 class="receipt-section-title">Completed Payments Breakdown</h4>
        <table class="receipt-table">
          <thead>
            <tr>
              <th style="width: 34px; text-align: center;">#</th>
              <th>Date</th>
              <th>Receipt #</th>
              ${rf.showPaymentMethod !== false ? '<th>Method</th>' : ''}
              ${rf.showMpesaRef !== false ? '<th>Reference</th>' : ''}
              <th style="text-align: right; width: 135px;">Amount (${this.escapeHtml(currencyCode)})</th>
            </tr>
          </thead>
          <tbody>
            ${historyRows}
          </tbody>
        </table>
      ` : ''}

      <!-- Invoice Line Items Breakdown -->
      ${itemsRows ? `
        <h4 class="receipt-section-title">Invoice Items Covered${data.invoiceTitle ? ` — ${this.escapeHtml(this.cleanText(data.invoiceTitle))}` : ''}</h4>
        <table class="receipt-table">
          <thead>
            <tr>
              <th style="width: 34px; text-align: center;">#</th>
              <th>Item / Service Description</th>
              <th style="text-align: right; width: 60px;">Qty</th>
              <th style="text-align: right; width: 125px;">Unit Price</th>
              <th style="text-align: right; width: 135px;">Total (${this.escapeHtml(currencyCode)})</th>
            </tr>
          </thead>
          <tbody>
            ${itemsRows}
          </tbody>
        </table>
      ` : ''}

      <!-- Balance & Settlement Totals Summary -->
      ${rf.showBalanceSummary !== false ? `
        <div class="receipt-totals-area">
          <div class="receipt-totals-box">
            <div class="receipt-totals-row">
              <span>Invoice Total:</span>
              <span>${fmt(totalInvoiceNum)}</span>
            </div>
            ${!isFullSettlement && totalPaidToDateNum > amountPaidNum + 0.01 ? `
              <div class="receipt-totals-row">
                <span>Total Paid to Date:</span>
                <span>${fmt(totalPaidToDateNum)}</span>
              </div>
            ` : ''}
            <div class="receipt-totals-row grand">
              <span>${isFullSettlement ? 'Total Settled:' : 'This Payment:'}</span>
              <span>${fmt(amountPaidNum)}</span>
            </div>
            <div class="receipt-totals-row" style="color: ${balanceNum <= 0.01 ? '#059669' : '#b45309'}; font-weight: 700; margin-bottom: 0;">
              <span>Outstanding Balance:</span>
              <span>${fmt(balanceNum)}</span>
            </div>
          </div>
        </div>
      ` : ''}

      <!-- Payment / Settlement Notes -->
      ${rf.showNotes !== false && cleanNotes ? `
        <div class="receipt-notes-box">
          <strong>Payment Notes:</strong> ${this.escapeHtml(cleanNotes)}
        </div>
      ` : ''}

      <!-- Footer Note -->
      <div class="receipt-footer">
        <p style="margin: 0 0 4px 0; font-weight: 600;">${this.escapeHtml(rf.receiptFooterNote || 'Thank you for your payment.')}</p>
        <p style="margin: 0;">Issued by ${tenantNameEsc} &bull; Official Electronic Receipt &bull; ${this.formatDate(data.paymentDate)}</p>
      </div>
    </div>
  </div>
</body>
</html>`;
  }

  /**
   * Generates Payment Receipt PDF and optionally streams to response or returns buffer
   */
  async generateReceiptPdf(data: ReceiptPdfData, res?: Response): Promise<Buffer> {
    const safeRecNum = sanitizePdfFilenamePart(data.receiptNumber, 'receipt');
    const filename = `Receipt-${safeRecNum}.pdf`;
    const browser = await this.getBrowser();
    let pdfBuffer: Buffer | null = null;

    if (browser) {
      const page = await browser.newPage();
      try {
        await page.setViewport({ width: 1200, height: 1600, deviceScaleFactor: 2 });
        const html = await this.generateReceiptHtml(data);
        await page.setContent(html, { waitUntil: 'load', timeout: 15000 }).catch(async () => {
          await page.setContent(html, { waitUntil: 'load' });
        });
        await page.evaluateHandle('document.fonts.ready').catch(() => {});
        const pdfBytes = await page.pdf({
          format: 'A4',
          printBackground: true,
          preferCSSPageSize: true,
          margin: { top: '0', right: '0', bottom: '0', left: '0' },
        });
        pdfBuffer = Buffer.from(pdfBytes);
      } catch (chromeErr: any) {
        pdfLogger.warn('Headless browser receipt PDF rendering failed. Falling back to PDFKit.', {
          error: chromeErr?.message,
        });
        pdfBuffer = null;
      } finally {
        await page.close().catch(() => {});
      }
    }

    if (!pdfBuffer) {
      pdfBuffer = await this.generateReceiptPdfWithPdfKit(data);
    }

    if (res && typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Length', pdfBuffer.length);
      (res as any).end(pdfBuffer);
    }

    return pdfBuffer;
  }

  /**
   * High-fidelity PDFKit fallback for receipts matching all 8 invoice themes,
   * complete tenant details, receiptFields toggles, currency, and installment history.
   */
  private async generateReceiptPdfWithPdfKit(data: ReceiptPdfData): Promise<Buffer> {
    const rf: TenantReceiptFields = {
      showTenantLogo: true,
      showTenantAddress: true,
      showTenantEmail: true,
      showTenantPhone: true,
      showTenantKraPin: true,
      showClientEmail: true,
      showClientPhone: true,
      showClientAddress: true,
      showClientKraPin: true,
      showPaymentMethod: true,
      showMpesaRef: true,
      showBankDetails: true,
      showProject: true,
      showItemsBreakdown: true,
      showPaymentHistory: true,
      showBalanceSummary: true,
      showNotes: true,
      showWatermark: true,
      matchInvoiceTheme: true,
      receiptTemplate: 'match_invoice',
      receiptFooterNote: 'Thank you for your payment. For any billing queries, contact our accounts department.',
      ...(data.receiptFields || {}),
    };

    const template =
      rf.matchInvoiceTheme === false && rf.receiptTemplate && rf.receiptTemplate !== 'match_invoice'
        ? sanitizeTemplateName(rf.receiptTemplate)
        : sanitizeTemplateName(data.template || 'modern');
    const primaryColor = sanitizeHexColor(data.customColor || data.tenant.primaryColor, '#4F46E5');
    const currencyCode = normalizeCurrencyCode(data.currency);
    const fmt = (val: any) => formatCurrency(val, currencyCode);

    const isFullSettlement =
      data.receiptType === 'FULL_SETTLEMENT' ||
      (parseFloat(String(data.balanceDue ?? 0)) <= 0.01 && data.receiptType !== 'PAYMENT');
    const balanceNum = Math.max(0, parseFloat(String(data.balanceDue ?? 0)) || 0);
    const amountPaidNum = parseFloat(String(data.amountPaid ?? 0)) || 0;
    const totalInvoiceNum = parseFloat(String(data.totalInvoiceAmount ?? 0)) || 0;
    const totalPaidToDateNum =
      data.totalPaidToDate !== undefined && data.totalPaidToDate !== null
        ? parseFloat(String(data.totalPaidToDate)) || 0
        : (isFullSettlement ? Math.max(amountPaidNum, totalInvoiceNum) : amountPaidNum);

    const darkSlate = '#0F172A';
    const mutedGray = '#64748B';
    const borderGray = '#E2E8F0';
    const lightBg = '#F8FAFC';

    let fontRegular = 'Helvetica';
    let fontBold = 'Helvetica-Bold';
    if (template === 'classic' || template === 'executive') {
      fontRegular = 'Times-Roman';
      fontBold = 'Times-Bold';
    } else if (template === 'compact') {
      fontRegular = 'Courier';
      fontBold = 'Courier-Bold';
    }

    const logoBuffer = rf.showTenantLogo !== false ? await this.getLogoBuffer(data.tenant.logoUrl) : null;

    return new Promise<Buffer>((resolve) => {
      const doc = new PDFDocument({
        size: 'A4',
        margin: template === 'compact' ? 30 : 36,
        info: {
          Title: `Receipt ${data.receiptNumber}`,
          Author: this.cleanText(data.tenant.name),
          Subject: isFullSettlement ? 'Official Full Payment Receipt' : 'Official Payment Receipt',
        },
      });
      const chunks: Buffer[] = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));

      const pageWidth = 595.28;
      const pageHeight = 841.89;
      let leftX = 36;
      let contentWidth = 523;
      let rightColX = 355;
      let topY = 36;

      if (template === 'corporate' || template === 'bold') {
        doc.rect(0, 0, pageWidth, 96).fill(primaryColor);
        topY = 20;
      } else if (template === 'creative') {
        doc.rect(0, 0, 12, pageHeight).fill(primaryColor);
        leftX = 46;
        contentWidth = 513;
        rightColX = 365;
      } else if (template === 'classic') {
        doc.rect(18, 18, pageWidth - 36, pageHeight - 36).strokeColor(primaryColor).lineWidth(2).stroke();
        doc.rect(21, 21, pageWidth - 42, pageHeight - 42).strokeColor(primaryColor).lineWidth(0.75).stroke();
        leftX = 38;
        contentWidth = 519;
      } else if (template === 'executive') {
        doc.roundedRect(18, 18, pageWidth - 36, pageHeight - 36, 8).strokeColor(primaryColor).lineWidth(2).stroke();
        doc.roundedRect(22, 22, pageWidth - 44, pageHeight - 44, 6).strokeColor(borderGray).lineWidth(0.75).stroke();
        leftX = 40;
        contentWidth = 515;
      }

      const isHeaderWhite = template === 'corporate' || template === 'bold';
      const headerTextColor = isHeaderWhite ? '#FFFFFF' : darkSlate;
      const headerMutedColor = isHeaderWhite ? '#F1F5F9' : mutedGray;
      const brandAccent = isHeaderWhite ? '#FFFFFF' : primaryColor;

      let brandX = leftX;
      if (logoBuffer) {
        try {
          doc.image(logoBuffer, leftX, topY, { fit: [95, 44] });
          brandX = leftX + 106;
        } catch {}
      }

      const brandWidth = rightColX - brandX - 12;
      doc.fillColor(brandAccent).fontSize(15).font(fontBold).text(this.cleanText(data.tenant.name || 'Organization'), brandX, topY, { width: brandWidth });
      let vendorY = doc.y + 3;
      doc.fontSize(8.5).font(fontRegular).fillColor(headerMutedColor);

      const tenantAddressLine = [data.tenant.address, data.tenant.city, data.tenant.country]
        .filter((v) => v && String(v).trim())
        .join(', ');
      if (rf.showTenantAddress !== false && tenantAddressLine) {
        doc.text(this.cleanText(tenantAddressLine), brandX, vendorY, { width: brandWidth });
        vendorY = doc.y + 2;
      }
      if (rf.showTenantEmail !== false && data.tenant.email) {
        doc.text(`Email: ${data.tenant.email}`, brandX, vendorY, { width: brandWidth });
        vendorY = doc.y + 2;
      }
      if (rf.showTenantPhone !== false && data.tenant.phone) {
        doc.text(`Phone: ${data.tenant.phone}`, brandX, vendorY, { width: brandWidth });
        vendorY = doc.y + 2;
      }
      if (rf.showTenantKraPin !== false && data.tenant.kraPin) {
        doc.text(`Tax ID: ${data.tenant.kraPin}`, brandX, vendorY, { width: brandWidth });
        vendorY = doc.y + 2;
      }

      const metaWidth = leftX + contentWidth - rightColX;
      let metaY = topY;
      const badgeLabel = isFullSettlement ? 'FULL PAYMENT RECEIPT' : 'OFFICIAL RECEIPT';
      doc.fontSize(8).font(fontBold).fillColor(isHeaderWhite ? '#FFFFFF' : '#065F46').text(badgeLabel, rightColX, metaY, { width: metaWidth, align: 'right' });
      metaY = doc.y + 3;
      doc.fontSize(13).font(fontBold).fillColor(headerTextColor).text(data.receiptNumber, rightColX, metaY, { width: metaWidth, align: 'right' });
      metaY = doc.y + 3;
      doc.fontSize(8.5).font(fontRegular).fillColor(headerMutedColor);
      doc.text(`Invoice Ref: ${data.invoiceNumber}`, rightColX, metaY, { width: metaWidth, align: 'right' });
      metaY = doc.y + 2;
      doc.text(`${isFullSettlement ? 'Settlement Date' : 'Payment Date'}: ${this.formatDate(data.paymentDate)}`, rightColX, metaY, { width: metaWidth, align: 'right' });
      metaY = doc.y + 2;
      if (rf.showProject !== false && data.project?.code) {
        doc.text(`Project: ${data.project.code}`, rightColX, metaY, { width: metaWidth, align: 'right' });
        metaY = doc.y + 2;
      }

      let curY = Math.max(vendorY, metaY, isHeaderWhite ? 110 : topY + 66) + 14;
      if (!isHeaderWhite) {
        doc.moveTo(leftX, curY - 8).lineTo(leftX + contentWidth, curY - 8).strokeColor(primaryColor).lineWidth(1.5).stroke();
      }

      // Payment Summary Strip
      doc.rect(leftX, curY, contentWidth, 44).fill(lightBg).stroke(borderGray);
      doc.rect(leftX, curY, 4, 44).fill(primaryColor);

      const colW = (contentWidth - 24) / 3;
      doc.fontSize(7.5).font(fontBold).fillColor(mutedGray).text(isFullSettlement ? 'TOTAL SETTLED' : 'AMOUNT RECEIVED', leftX + 12, curY + 7, { width: colW });
      doc.fontSize(12).font(fontBold).fillColor(primaryColor).text(fmt(amountPaidNum), leftX + 12, curY + 20, { width: colW });

      if (rf.showPaymentMethod !== false) {
        doc.fontSize(7.5).font(fontBold).fillColor(mutedGray).text('PAYMENT METHOD', leftX + 12 + colW, curY + 7, { width: colW });
        doc.fontSize(9.5).font(fontBold).fillColor(darkSlate).text(this.cleanText(data.paymentMethod), leftX + 12 + colW, curY + 21, { width: colW });
      }
      if (rf.showMpesaRef !== false) {
        doc.fontSize(7.5).font(fontBold).fillColor(mutedGray).text('REFERENCE', leftX + 12 + colW * 2, curY + 7, { width: colW });
        doc.fontSize(9.5).font(fontBold).fillColor(darkSlate).text(this.cleanText(data.paymentReference || 'SETTLED'), leftX + 12 + colW * 2, curY + 21, { width: colW });
      }
      curY += 56;

      // Client & Settlement Account
      const halfW = (contentWidth - 14) / 2;
      const clientStartY = curY;
      doc.fontSize(8).font(fontBold).fillColor(mutedGray).text('RECEIVED FROM (CLIENT)', leftX, curY);
      curY = doc.y + 3;
      doc.fontSize(10.5).font(fontBold).fillColor(darkSlate).text(this.cleanText(data.client.name || 'Valued Client'), leftX, curY, { width: halfW });
      curY = doc.y + 2;
      doc.fontSize(8.5).font(fontRegular).fillColor(mutedGray);
      const clientAddr = [data.client.address, data.client.city].filter(Boolean).join(', ');
      if (rf.showClientAddress !== false && clientAddr) {
        doc.text(this.cleanText(clientAddr), leftX, curY, { width: halfW });
        curY = doc.y + 2;
      }
      if (rf.showClientEmail !== false && data.client.email) {
        doc.text(`Email: ${data.client.email}`, leftX, curY, { width: halfW });
        curY = doc.y + 2;
      }
      if (rf.showClientPhone !== false && data.client.phone) {
        doc.text(`Phone: ${data.client.phone}`, leftX, curY, { width: halfW });
        curY = doc.y + 2;
      }
      if (rf.showClientKraPin !== false && data.client.kraPin) {
        doc.text(`Tax ID: ${data.client.kraPin}`, leftX, curY, { width: halfW });
        curY = doc.y + 2;
      }

      let rightBoxY = clientStartY;
      const kitReceiptOptions = resolveDocumentPaymentOptions({
        paymentOptions: data.tenant.paymentOptions,
        bankDetails: data.tenant.bankDetails,
        showPaymentOptions: rf.showBankDetails !== false,
      });
      const kitReceiptMpesa = buildMpesaPaymentLine({
        shortcode: data.tenant.darajaShortcode,
        shortcodeType: data.tenant.darajaShortcodeType,
        show: rf.showMpesaRef !== false,
      });
      if (kitReceiptOptions.length || kitReceiptMpesa) {
        const rx = leftX + halfW + 14;
        doc.fontSize(8).font(fontBold).fillColor(mutedGray).text('PAYMENT ACCOUNT DETAILS', rx, rightBoxY, { width: halfW });
        rightBoxY = doc.y + 3;
        doc.fontSize(8.5).font(fontRegular).fillColor(darkSlate);
        if (kitReceiptMpesa) {
          doc.text(`${kitReceiptMpesa.title}: ${kitReceiptMpesa.parts[0].value}`, rx, rightBoxY, { width: halfW });
          rightBoxY = doc.y + 3;
        }
        for (const opt of kitReceiptOptions) {
          const body = paymentOptionHtmlToPlainText(opt.html);
          doc.text([opt.title, body].filter(Boolean).join(': '), rx, rightBoxY, { width: halfW });
          rightBoxY = doc.y + 3;
        }
      }

      curY = Math.max(curY, rightBoxY) + 14;

      // Payment History Table (for Full Receipts with installments)
      if (rf.showPaymentHistory !== false && Array.isArray(data.paymentsHistory) && data.paymentsHistory.length > 0) {
        doc.fontSize(8.5).font(fontBold).fillColor(darkSlate).text('COMPLETED PAYMENTS BREAKDOWN', leftX, curY);
        curY = doc.y + 5;
        doc.rect(leftX, curY, contentWidth, 20).fill(template === 'corporate' ? primaryColor : '#F1F5F9');
        doc.fillColor(template === 'corporate' ? '#FFFFFF' : '#475569').fontSize(8).font(fontBold);
        doc.text('Date', leftX + 6, curY + 6, { width: 85 });
        doc.text('Receipt #', leftX + 95, curY + 6, { width: 110 });
        doc.text('Method / Ref', leftX + 210, curY + 6, { width: 195 });
        doc.text(`Amount (${currencyCode})`, leftX + 410, curY + 6, { width: contentWidth - 418, align: 'right' });
        curY += 20;

        for (const p of data.paymentsHistory) {
          doc.moveTo(leftX, curY + 19).lineTo(leftX + contentWidth, curY + 19).strokeColor(borderGray).lineWidth(0.5).stroke();
          doc.fillColor(darkSlate).fontSize(8).font(fontRegular);
          doc.text(this.formatDate(p.paymentDate), leftX + 6, curY + 5, { width: 85 });
          doc.font(fontBold).text(this.cleanText(p.receiptNumber), leftX + 95, curY + 5, { width: 110 });
          doc.font(fontRegular).text(`${this.cleanText(p.paymentMethod)}${p.paymentReference ? ' · ' + this.cleanText(p.paymentReference) : ''}`, leftX + 210, curY + 5, { width: 195, ellipsis: true });
          doc.font(fontBold).text(fmt(p.amount), leftX + 410, curY + 5, { width: contentWidth - 418, align: 'right' });
          curY += 19;
        }
        curY += 12;
      }

      // Invoice Items Table
      if (rf.showItemsBreakdown !== false && Array.isArray(data.items) && data.items.length > 0) {
        doc.fontSize(8.5).font(fontBold).fillColor(darkSlate).text('INVOICE ITEMS COVERED', leftX, curY);
        curY = doc.y + 5;
        doc.rect(leftX, curY, contentWidth, 20).fill(template === 'corporate' ? primaryColor : (template === 'executive' ? '#1E293B' : '#F1F5F9'));
        doc.fillColor(template === 'corporate' || template === 'executive' ? '#FFFFFF' : '#475569').fontSize(8).font(fontBold);
        doc.text('Description', leftX + 6, curY + 6, { width: 250 });
        doc.text('Qty', leftX + 260, curY + 6, { width: 45, align: 'right' });
        doc.text('Unit Price', leftX + 310, curY + 6, { width: 95, align: 'right' });
        doc.text(`Total (${currencyCode})`, leftX + 410, curY + 6, { width: contentWidth - 418, align: 'right' });
        curY += 20;

        for (const item of data.items) {
          doc.moveTo(leftX, curY + 19).lineTo(leftX + contentWidth, curY + 19).strokeColor(borderGray).lineWidth(0.5).stroke();
          doc.fillColor(darkSlate).fontSize(8).font(fontRegular);
          doc.text(this.cleanText(item.description), leftX + 6, curY + 5, { width: 250, ellipsis: true });
          doc.text(String(item.quantity), leftX + 260, curY + 5, { width: 45, align: 'right' });
          doc.text(fmt(item.unitPrice), leftX + 310, curY + 5, { width: 95, align: 'right' });
          doc.font(fontBold).text(fmt(item.lineTotal), leftX + 410, curY + 5, { width: contentWidth - 418, align: 'right' });
          curY += 19;
        }
        curY += 12;
      }

      // Totals Summary Box
      if (rf.showBalanceSummary !== false) {
        const boxW = 225;
        const boxX = leftX + contentWidth - boxW;
        const showToDate = !isFullSettlement && totalPaidToDateNum > amountPaidNum + 0.01;
        const boxH = showToDate ? 78 : 62;
        doc.rect(boxX, curY, boxW, boxH).fill(lightBg).stroke(borderGray);
        doc.moveTo(boxX, curY).lineTo(boxX + boxW, curY).strokeColor(primaryColor).lineWidth(2.5).stroke();

        let ty = curY + 8;
        doc.fontSize(8.5).font(fontRegular).fillColor(mutedGray).text('Invoice Total:', boxX + 10, ty);
        doc.font(fontBold).fillColor(darkSlate).text(fmt(totalInvoiceNum), boxX + 100, ty, { width: boxW - 110, align: 'right' });
        ty += 16;

        if (showToDate) {
          doc.font(fontRegular).fillColor(mutedGray).text('Paid to Date:', boxX + 10, ty);
          doc.font(fontBold).fillColor(darkSlate).text(fmt(totalPaidToDateNum), boxX + 100, ty, { width: boxW - 110, align: 'right' });
          ty += 16;
        }

        doc.font(fontBold).fillColor(primaryColor).text(isFullSettlement ? 'Total Settled:' : 'This Payment:', boxX + 10, ty);
        doc.text(fmt(amountPaidNum), boxX + 100, ty, { width: boxW - 110, align: 'right' });
        ty += 16;

        doc.font(fontBold).fillColor(balanceNum <= 0.01 ? '#059669' : '#B45309').text('Balance Due:', boxX + 10, ty);
        doc.text(fmt(balanceNum), boxX + 100, ty, { width: boxW - 110, align: 'right' });
        curY += boxH + 14;
      }

      if (rf.showNotes !== false && data.paymentNotes) {
        doc.fontSize(8.5).font(fontBold).fillColor(darkSlate).text('Payment Notes:', leftX, curY);
        curY = doc.y + 2;
        doc.fontSize(8).font(fontRegular).fillColor(mutedGray).text(this.cleanText(data.paymentNotes), leftX, curY, { width: contentWidth });
        curY = doc.y + 10;
      }

      // Footer
      doc.moveTo(leftX, curY + 4).lineTo(leftX + contentWidth, curY + 4).strokeColor(borderGray).lineWidth(0.75).stroke();
      doc.fontSize(8.5).font(fontBold).fillColor(darkSlate).text(this.cleanText(rf.receiptFooterNote || 'Thank you for your payment.'), leftX, curY + 10, { width: contentWidth, align: 'center' });
      doc.fontSize(7.5).font(fontRegular).fillColor(mutedGray).text(`Issued by ${this.cleanText(data.tenant.name)} • Official Electronic Receipt • ${this.formatDate(data.paymentDate)}`, leftX, doc.y + 3, { width: contentWidth, align: 'center' });

      doc.end();
    });
  }

  /**
   * PDFKit fallback generator - High-fidelity implementation matching all 8 templates
   */
  private async generateDocumentPdfWithPdfKit(data: DocumentPdfData, res: Response): Promise<void> {
    const template = sanitizeTemplateName(data.template);
    const primaryColor = sanitizeHexColor(data.customColor || data.tenant.primaryColor, '#4F46E5');
    const currencyCode = normalizeCurrencyCode(data.currency);
    const fmt = (val: any) => formatCurrency(val, currencyCode);
    const darkSlate = '#0F172A';
    const mutedGray = '#64748B';
    const borderGray = '#E2E8F0';
    const lightBg = '#F8FAFC';
    const isInvoice = data.type === 'invoice';

    const df: TenantDisplayFields = {
      showTenantPhone: true,
      showTenantEmail: true,
      showTenantAddress: true,
      showTenantKraPin: true,
      showClientPhone: true,
      showClientEmail: true,
      showClientAddress: true,
      showClientKraPin: true,
      showBankDetails: true,
      showPaymentTerms: true,
      showMpesaDetails: true,
      showTaxBreakdown: true,
      showDiscount: true,
      showProject: true,
      showNotes: true,
      showTerms: true,
      showEtimsQr: true,
      ...(data.displayFields || {}),
    };

    let fontRegular = 'Helvetica';
    let fontBold = 'Helvetica-Bold';
    let fontItalic = 'Helvetica-Oblique';

    if (template === 'classic' || template === 'executive') {
      fontRegular = 'Times-Roman';
      fontBold = 'Times-Bold';
      fontItalic = 'Times-Italic';
    } else if (template === 'compact') {
      fontRegular = 'Courier';
      fontBold = 'Courier-Bold';
      fontItalic = 'Courier-Oblique';
    }

    const doc = new PDFDocument({
      size: 'A4',
      margin: template === 'compact' ? 30 : 36,
      info: {
        Title: `${data.type === 'invoice' ? 'Invoice' : 'Quotation'} ${data.documentNumber}`,
        Author: this.cleanText(data.tenant.name),
        Subject: this.cleanText(data.title || (data.type === 'invoice' ? 'Tax Invoice' : 'Quotation')),
      },
    });

    const safeDocNum = sanitizePdfFilenamePart(data.documentNumber, 'document');
    const filename = `${data.type === 'invoice' ? 'Invoice' : 'Quotation'}-${safeDocNum}.pdf`;
    if (typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }

    doc.pipe(res);

    const logoBuffer = await this.getLogoBuffer(data.tenant.logoUrl);
    const pageWidth = 595.28;
    const pageHeight = 841.89;

    let leftX = 36;
    let contentWidth = 523;
    let rightColX = 360;
    let topY = 36;

    // Apply template border/frame decorations
    if (template === 'corporate') {
      doc.rect(0, 0, pageWidth, 90).fill(primaryColor);
      topY = 22;
      leftX = 36;
      contentWidth = 523;
    } else if (template === 'bold') {
      doc.rect(0, 0, pageWidth, 95).fill(primaryColor);
      topY = 24;
      leftX = 36;
      contentWidth = 523;
    } else if (template === 'creative') {
      doc.rect(0, 0, 12, pageHeight).fill(primaryColor);
      leftX = 46;
      contentWidth = 513;
      rightColX = 370;
    } else if (template === 'classic') {
      doc.rect(18, 18, pageWidth - 36, pageHeight - 36).strokeColor(primaryColor).lineWidth(2).stroke();
      doc.rect(21, 21, pageWidth - 42, pageHeight - 42).strokeColor(primaryColor).lineWidth(0.75).stroke();
      leftX = 38;
      contentWidth = 519;
      rightColX = 360;
    } else if (template === 'executive') {
      doc.roundedRect(18, 18, pageWidth - 36, pageHeight - 36, 8).strokeColor(primaryColor).lineWidth(2).stroke();
      doc.roundedRect(22, 22, pageWidth - 44, pageHeight - 44, 6).strokeColor(borderGray).lineWidth(0.75).stroke();
      leftX = 40;
      contentWidth = 515;
      rightColX = 360;
    }

    // Render Brand & Logo
    let brandTextX = leftX;
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, leftX, topY, { fit: [110, 48] });
        brandTextX = leftX + 120;
      } catch {}
    }

    const isHeaderWhite = template === 'corporate' || template === 'bold';
    const headerTextColor = isHeaderWhite ? '#FFFFFF' : darkSlate;
    const headerMutedColor = isHeaderWhite ? '#F1F5F9' : mutedGray;
    const brandWidth = rightColX - brandTextX - 15;

    doc.fillColor(headerTextColor).fontSize(16).font(fontBold).text(this.cleanText(data.tenant.name), brandTextX, topY, { width: brandWidth });
    let vendorY = doc.y + 3;

    doc.fontSize(8.5).font(fontRegular).fillColor(headerMutedColor);
    if (df.showTenantAddress !== false) {
      const tenantAddr = this.cleanText([data.tenant.address, data.tenant.city, data.tenant.country].filter(Boolean).join(', ') || 'Nairobi, Kenya');
      doc.text(tenantAddr, brandTextX, vendorY, { width: brandWidth });
      vendorY = doc.y + 2;
    }
    if (df.showTenantEmail !== false && data.tenant.email) {
      doc.text(`Email: ${data.tenant.email}`, brandTextX, vendorY, { width: brandWidth });
      vendorY = doc.y + 2;
    }
    if (df.showTenantPhone !== false && data.tenant.phone) {
      doc.text(`Phone: ${data.tenant.phone}`, brandTextX, vendorY, { width: brandWidth });
      vendorY = doc.y + 2;
    }
    if (df.showTenantKraPin !== false && data.tenant.kraPin) {
      doc.text(`Tax ID: ${data.tenant.kraPin}`, brandTextX, vendorY, { width: brandWidth });
      vendorY = doc.y + 2;
    }

    // Render Status Badge & Meta Block (matching preview top-right)
    const metaColWidth = leftX + contentWidth - rightColX;
    let metaCurrentY = topY;

    const isPaid = data.status === 'PAID';
    const badgeText = (isInvoice ? (isPaid ? 'PAID' : 'UNPAID') : data.status).toUpperCase();
    const badgeW = Math.max(65, doc.widthOfString(badgeText) + 26);
    const badgeH = 17;
    const badgeX = leftX + contentWidth - badgeW;

    let badgeBg = '#FEE2E2';
    let badgeBorder = '#FECACA';
    let badgeColor = '#991B1B';
    let dotColor = '#EF4444';

    if (isPaid || data.status === 'CONVERTED') {
      badgeBg = '#D1FAE5';
      badgeBorder = '#A7F3D0';
      badgeColor = '#065F46';
      dotColor = '#10B981';
    } else if (!isInvoice && data.status === 'SENT') {
      badgeBg = '#DBEAFE';
      badgeBorder = '#BFDBFE';
      badgeColor = '#1E40AF';
      dotColor = '#3B82F6';
    }

    if (isHeaderWhite) {
      badgeBg = '#FFFFFF';
      badgeBorder = isPaid ? '#10B981' : '#EF4444';
      badgeColor = isPaid ? '#065F46' : '#991B1B';
      dotColor = isPaid ? '#10B981' : '#EF4444';
    }

    doc.roundedRect(badgeX, metaCurrentY, badgeW, badgeH, 6).fill(badgeBg).stroke(badgeBorder);
    doc.circle(badgeX + 8, metaCurrentY + 8.5, 3).fill(dotColor);
    doc.fontSize(8.5).font(fontBold).fillColor(badgeColor).text(badgeText, badgeX + 15, metaCurrentY + 4.5, { width: badgeW - 18, align: 'center' });
    metaCurrentY += 23;

    doc.fillColor(headerTextColor).fontSize(14).font(fontBold).text(data.documentNumber, rightColX, metaCurrentY, { width: metaColWidth, align: 'right' });
    metaCurrentY = doc.y + 3;

    doc.fontSize(8.5).font(fontRegular).fillColor(headerMutedColor);
    doc.text(`Issue Date: ${this.formatDate(data.issueDate)}`, rightColX, metaCurrentY, { width: metaColWidth, align: 'right' });
    metaCurrentY = doc.y + 2;

    if (df.showPaymentTerms !== false && data.dueDateOrValidUntil) {
      doc.text(`${data.dueDateLabel}: ${this.formatDate(data.dueDateOrValidUntil)}`, rightColX, metaCurrentY, { width: metaColWidth, align: 'right' });
      metaCurrentY = doc.y + 2;
    }

    const headerBottomY = Math.max(vendorY, metaCurrentY, topY + 70);
    let partiesTopY = (template === 'corporate' || template === 'bold') ? 115 : headerBottomY + 16;

    // Header divider rule for modern/classic
    if (template === 'modern') {
      doc.moveTo(leftX, partiesTopY - 8).lineTo(leftX + contentWidth, partiesTopY - 8).strokeColor(primaryColor).lineWidth(1.5).stroke();
    } else if (template === 'classic') {
      doc.moveTo(leftX, partiesTopY - 8).lineTo(leftX + contentWidth, partiesTopY - 8).strokeColor(primaryColor).lineWidth(1).stroke();
    }

    // Client Parties Row + Project on Right (matching preview layout)
    const clientHeading = isInvoice ? 'BILLED TO:' : 'ESTIMATE PREPARED FOR:';

    doc.fillColor(darkSlate).fontSize(8.5).font(fontBold).text(clientHeading, leftX, partiesTopY);
    let clientY = doc.y + 3;
    doc.fontSize(10.5).font(fontBold).fillColor(darkSlate).text(this.cleanText(data.client.name), leftX, clientY);
    clientY = doc.y + 2;

    doc.fontSize(8.5).font(fontRegular).fillColor(mutedGray);
    if (df.showClientAddress !== false && data.client.address) {
      const clientAddr = this.cleanText(data.client.address) + (data.client.city ? ', ' + this.cleanText(data.client.city) : '');
      doc.text(clientAddr, leftX, clientY, { width: 300 });
      clientY = doc.y + 2;
    }
    if (df.showClientEmail !== false && data.client.email) {
      doc.text(`Email: ${data.client.email}`, leftX, clientY);
      clientY = doc.y + 2;
    }
    if (df.showClientPhone !== false && data.client.phone) {
      doc.text(`Phone: ${data.client.phone}`, leftX, clientY);
      clientY = doc.y + 2;
    }
    if (df.showClientKraPin !== false && data.client.kraPin) {
      doc.text(`Client tax ID: ${data.client.kraPin}`, leftX, clientY);
      clientY = doc.y + 2;
    }

    // Project block positioned on the right (matching preview)
    if (df.showProject !== false && (data.project?.name || data.project?.code)) {
      doc.fillColor(darkSlate).fontSize(8.5).font(fontBold).text('PROJECT:', rightColX, partiesTopY, { width: metaColWidth, align: 'right' });
      const projText = data.project.name ? `${data.project.name} (${data.project.code})` : data.project.code;
      doc.fontSize(9.5).font(fontBold).fillColor(primaryColor).text(projText, rightColX, partiesTopY + 14, { width: metaColWidth, align: 'right' });
    }

    const tableTopY = Math.max(clientY, partiesTopY + 48) + 14;

    // Items Table Setup (matching preview columns)
    const pdfTaxMeta = resolveDocumentTaxMeta({
      taxType: data.taxType,
      pricingMode: data.pricingMode,
      includeVat: data.includeVat,
      taxAmount: data.taxAmount,
    });
    const hasTaxableVat = pdfTaxMeta.isTaxableVat;
    const hasVatCol = df.showTaxBreakdown !== false && (isInvoice ? hasTaxableVat : true);
    const pdfUnitPriceHeader = hasTaxableVat && pdfTaxMeta.isInclusive ? 'Unit Price (Incl.)' : 'Unit Price';
    let descW = 225;
    let qtyW = 35;
    let priceW = 85;
    let vatW = hasVatCol ? 75 : 0;
    let totalW = contentWidth - (descW + qtyW + priceW + vatW);

    let descX = leftX;
    let qtyX = descX + descW;
    let priceX = qtyX + qtyW;
    let vatX = priceX + priceW;
    let totalX = vatX + vatW;

    // Table Header Styling per Template
    if (template === 'corporate') {
      doc.rect(leftX, tableTopY, contentWidth, 22).fill(primaryColor);
      doc.fillColor('#FFFFFF').fontSize(8.5).font(fontBold);
    } else if (template === 'executive') {
      doc.rect(leftX, tableTopY, contentWidth, 22).fill('#1E293B');
      doc.fillColor('#F8FAFC').fontSize(8.5).font(fontBold);
    } else if (template === 'classic') {
      doc.rect(leftX, tableTopY, contentWidth, 22).fill('#F1F5F9').stroke(borderGray);
      doc.fillColor(darkSlate).fontSize(8.5).font(fontBold);
    } else if (template === 'creative' || template === 'bold') {
      doc.rect(leftX, tableTopY, contentWidth, 22).fill('#F8FAFC');
      doc.moveTo(leftX, tableTopY + 22).lineTo(leftX + contentWidth, tableTopY + 22).strokeColor(primaryColor).lineWidth(2).stroke();
      doc.fillColor(primaryColor).fontSize(8.5).font(fontBold);
    } else if (template === 'minimal') {
      doc.moveTo(leftX, tableTopY + 22).lineTo(leftX + contentWidth, tableTopY + 22).strokeColor('#0F172A').lineWidth(1.5).stroke();
      doc.fillColor('#0F172A').fontSize(8.5).font(fontBold);
    } else {
      // Modern template (matching preview): clean light gray header with bottom accent rule
      doc.rect(leftX, tableTopY, contentWidth, 22).fill('#F1F5F9');
      doc.moveTo(leftX, tableTopY + 22).lineTo(leftX + contentWidth, tableTopY + 22).strokeColor(primaryColor).lineWidth(1.5).stroke();
      doc.fillColor('#475569').fontSize(8.5).font(fontBold);
    }

    if (isInvoice) {
      doc.text('Item Description', descX + 8, tableTopY + 6, { width: descW - 12 });
      doc.text('Qty', qtyX, tableTopY + 6, { width: qtyW, align: 'center' });
      doc.text(pdfUnitPriceHeader, priceX, tableTopY + 6, { width: priceW - 4, align: 'right' });
      if (hasVatCol) {
        doc.text('VAT (16%)', vatX, tableTopY + 6, { width: vatW - 4, align: 'right' });
      }
      doc.text('Amount', totalX, tableTopY + 6, { width: totalW - 8, align: 'right' });
    } else {
      doc.text('Item & Service Description', descX + 8, tableTopY + 6, { width: descW - 12 });
      doc.text('Qty', qtyX, tableTopY + 6, { width: qtyW, align: 'center' });
      doc.text(pdfUnitPriceHeader, priceX, tableTopY + 6, { width: priceW - 4, align: 'right' });
      if (hasVatCol) {
        doc.text('Tax', vatX, tableTopY + 6, { width: vatW - 4, align: 'right' });
      }
      doc.text(`Total (${currencyCode})`, totalX, tableTopY + 6, { width: totalW - 8, align: 'right' });
    }

    // Render Table Rows
    let currentY = tableTopY + 22;
    data.items.forEach((item, index) => {
      const isAlt = index % 2 === 1;
      if (isAlt && template !== 'minimal') {
        doc.rect(leftX, currentY, contentWidth, 22).fill('#FAFAFA');
      }
      doc.moveTo(leftX, currentY + 22).lineTo(leftX + contentWidth, currentY + 22).strokeColor(borderGray).lineWidth(0.5).stroke();

      if (template === 'compact' || template === 'classic') {
        doc.rect(leftX, currentY, contentWidth, 22).stroke(borderGray);
      }

      const qty = parseFloat(String(item.quantity)) || 1;
      const price = parseFloat(String(item.unitPrice)) || 0;
      const tax = (item.lineTax !== undefined && item.lineTax !== null)
        ? parseFloat(String(item.lineTax))
        : (hasTaxableVat ? (pdfTaxMeta.isInclusive ? (qty * price) - (qty * price / 1.16) : qty * price * 0.16) : 0);
      const total = (item.lineTotal !== undefined && item.lineTotal !== null)
        ? parseFloat(String(item.lineTotal))
        : (hasTaxableVat ? (pdfTaxMeta.isInclusive ? qty * price : qty * price * 1.16) : qty * price);

      doc.fillColor(darkSlate).fontSize(8.5).font(fontRegular);
      doc.text(this.cleanText(item.description), descX + 8, currentY + 6, { width: descW - 12, ellipsis: true });
      doc.text(String(qty), qtyX, currentY + 6, { width: qtyW, align: 'center' });
      doc.text(fmt(price), priceX, currentY + 6, { width: priceW - 4, align: 'right' });
      if (hasVatCol) {
        if (isInvoice) {
          doc.text(fmt(tax), vatX, currentY + 6, { width: vatW - 4, align: 'right' });
        } else {
          doc.text(pdfTaxMeta.shortLabel, vatX, currentY + 6, { width: vatW - 4, align: 'right' });
        }
      }
      doc.font(fontBold).text(fmt(total), totalX, currentY + 6, { width: totalW - 8, align: 'right' });
      currentY += 22;
    });

    // Totals Box (matching preview with Amount Paid & Balance Due)
    const totalsBoxW = 215;
    const totalsBoxX = leftX + contentWidth - totalsBoxW;
    let totalsBoxY = currentY + 14;

    const discountNum = parseFloat(String(data.discountAmount || 0));
    const hasDiscount = df.showDiscount !== false && discountNum > 0;
    const showTaxRow = df.showTaxBreakdown !== false;
    const showModeRow = showTaxRow && hasTaxableVat;
    const totalsBoxHeight = (isInvoice ? 105 : 75) + (showTaxRow ? 16 : 0) + (showModeRow ? 14 : 0) + (hasDiscount ? 16 : 0);

    doc.rect(totalsBoxX, totalsBoxY, totalsBoxW, totalsBoxHeight).fill(lightBg).stroke(borderGray);

    if (template === 'modern') {
      doc.moveTo(totalsBoxX, totalsBoxY).lineTo(totalsBoxX + totalsBoxW, totalsBoxY).strokeColor(primaryColor).lineWidth(3).stroke();
    } else if (template === 'corporate') {
      doc.rect(totalsBoxX, totalsBoxY, 4, totalsBoxHeight).fill(primaryColor);
    } else if (template === 'creative') {
      doc.rect(totalsBoxX, totalsBoxY, totalsBoxW, totalsBoxHeight).strokeColor(primaryColor).lineWidth(2).stroke();
    }

    let tRowY = totalsBoxY + 8;
    doc.fontSize(8.5).font(fontRegular).fillColor(mutedGray);
    doc.text(hasTaxableVat && pdfTaxMeta.isInclusive ? 'Subtotal (Base):' : 'Subtotal (Net):', totalsBoxX + 12, tRowY);
    doc.font(fontBold).fillColor(darkSlate).text(fmt(parseFloat(String(data.subtotal)) || 0), totalsBoxX + 90, tRowY, { width: totalsBoxW - 102, align: 'right' });
    tRowY += 16;

    if (showTaxRow) {
      doc.font(fontRegular).fillColor(mutedGray).text(pdfTaxMeta.summaryLineLabel, totalsBoxX + 12, tRowY);
      doc.font(fontBold).fillColor(hasTaxableVat ? darkSlate : mutedGray).text(
        fmt(hasTaxableVat ? (parseFloat(String(data.taxAmount)) || 0) : 0),
        totalsBoxX + 90,
        tRowY,
        { width: totalsBoxW - 102, align: 'right' }
      );
      tRowY += 16;
    }

    if (showModeRow) {
      doc.fontSize(7.5).font(fontRegular).fillColor(mutedGray).text('Pricing Mode:', totalsBoxX + 12, tRowY);
      doc.text(pdfTaxMeta.pricingModeLabel, totalsBoxX + 90, tRowY, { width: totalsBoxW - 102, align: 'right' });
      doc.fontSize(8.5);
      tRowY += 14;
    }

    if (hasDiscount) {
      doc.font(fontRegular).fillColor(mutedGray).text(isInvoice ? 'Discount:' : 'Special Discount:', totalsBoxX + 12, tRowY);
      doc.font(fontBold).fillColor(darkSlate).text(`- ${fmt(discountNum)}`, totalsBoxX + 90, tRowY, { width: totalsBoxW - 102, align: 'right' });
      tRowY += 16;
    }

    doc.moveTo(totalsBoxX + 12, tRowY).lineTo(totalsBoxX + totalsBoxW - 12, tRowY).strokeColor(borderGray).lineWidth(1).stroke();
    tRowY += 4;

    doc.fontSize(9.5).font(fontBold).fillColor(primaryColor);
    doc.text(isInvoice ? 'Grand Total:' : 'Estimated Total:', totalsBoxX + 12, tRowY);
    doc.text(fmt(parseFloat(String(data.totalAmount)) || 0), totalsBoxX + 90, tRowY, { width: totalsBoxW - 102, align: 'right' });
    tRowY += 18;

    if (isInvoice) {
      const paidNum = parseFloat(String(data.amountPaid || 0));
      const balNum = parseFloat(String(data.balanceDue ?? data.totalAmount));

      doc.fontSize(8.5).font(fontBold).fillColor('#059669');
      doc.text('Amount Paid:', totalsBoxX + 12, tRowY);
      doc.text(fmt(paidNum), totalsBoxX + 90, tRowY, { width: totalsBoxW - 102, align: 'right' });
      tRowY += 16;

      doc.moveTo(totalsBoxX + 12, tRowY - 2).lineTo(totalsBoxX + totalsBoxW - 12, tRowY - 2).strokeColor(borderGray).lineWidth(1).stroke();

      doc.fontSize(9).font(fontBold).fillColor('#EF4444');
      doc.text('Balance Due:', totalsBoxX + 12, tRowY);
      doc.text(fmt(balNum), totalsBoxX + 90, tRowY, { width: totalsBoxW - 102, align: 'right' });
    }

    let afterTotalsY = Math.max(totalsBoxY + totalsBoxHeight + 14, currentY + 14);

    // Settlement card: built-in M-Pesa line + each enabled payment option
    const kitPaymentOptions = resolveDocumentPaymentOptions({
      paymentOptions: data.tenant.paymentOptions,
      bankDetails: data.tenant.bankDetails,
      showPaymentOptions: df.showBankDetails !== false,
    });
    const kitMpesaLine = buildMpesaPaymentLine({
      shortcode: data.tenant.darajaShortcode,
      shortcodeType: data.tenant.darajaShortcodeType,
      reference: data.documentNumber,
      referenceLabel: isInvoice ? 'Account' : 'Reference',
      show: df.showMpesaDetails !== false,
    });
    if (kitPaymentOptions.length || kitMpesaLine) {
      const settlementBoxW = contentWidth;
      const innerW = settlementBoxW - 24;
      const innerX = leftX + 12;

      type KitBlock = { title: string; lines: Array<{ bullet: string | null; runs: Array<{ text: string; bold: boolean; italic: boolean }> }> };
      const blocks: KitBlock[] = [];
      if (kitMpesaLine) {
        blocks.push({
          title: kitMpesaLine.title,
          lines: kitMpesaLine.parts.map((part) => ({
            bullet: null,
            runs: [
              { text: `${part.label}: `, bold: false, italic: false },
              { text: part.value, bold: true, italic: false },
            ],
          })),
        });
      }
      for (const opt of kitPaymentOptions) {
        blocks.push({ title: opt.title, lines: paymentOptionHtmlToLines(opt.html) });
      }

      const lineHeight = (line: KitBlock['lines'][number]) => {
        doc.fontSize(8).font(fontRegular);
        const text = line.runs.map((r) => r.text).join('');
        return doc.heightOfString(text, { width: innerW - (line.bullet ? 12 : 0) }) + 2;
      };
      let contentH = 0;
      for (const block of blocks) {
        if (block.title) contentH += 12;
        for (const line of block.lines) contentH += lineHeight(line);
        contentH += 6;
      }
      const settlementBoxH = 20 + contentH + 2;

      if (afterTotalsY + settlementBoxH > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        afterTotalsY = doc.page.margins.top;
      }

      doc.rect(leftX, afterTotalsY, settlementBoxW, settlementBoxH).fill('#F8FAFC').stroke(borderGray);
      doc.fontSize(8).font(fontBold).fillColor(primaryColor).text('PAYMENT & SETTLEMENT DETAILS', innerX, afterTotalsY + 6);

      let setY = afterTotalsY + 20;
      for (const block of blocks) {
        if (block.title) {
          doc.fontSize(8).font(fontBold).fillColor(mutedGray).text(block.title, innerX, setY, { width: innerW });
          setY += 12;
        }
        for (const line of block.lines) {
          const h = lineHeight(line);
          let x = innerX;
          if (line.bullet) {
            doc.fontSize(8).font(fontRegular).fillColor(darkSlate).text(line.bullet, innerX, setY, { width: 12 });
            x += 12;
          }
          line.runs.forEach((run, idx) => {
            doc.fontSize(8).font(run.bold ? fontBold : fontRegular).fillColor(darkSlate);
            const opts = { width: innerW - (x - innerX), continued: idx < line.runs.length - 1 };
            if (idx === 0) doc.text(run.text, x, setY, opts);
            else doc.text(run.text, opts);
          });
          setY += h;
        }
        setY += 6;
      }

      afterTotalsY += settlementBoxH + 12;
    }

    // Tax verification banner (for invoices)
    if (isInvoice && df.showEtimsQr !== false && data.etims) {
      const etims = data.etims;
      const boxH = 78;
      const qrSize = 62;
      doc.rect(leftX, afterTotalsY, contentWidth, boxH).fill('#F7F7F6').stroke(borderGray);
      doc.fontSize(7.5).font(fontBold).fillColor('#1C1B18').text('Tax verification', leftX + 10, afterTotalsY + 8);
      const lines = [
        etims.controlUnit || etims.receiptNo ? `CU invoice no.: ${[etims.controlUnit, etims.receiptNo].filter(Boolean).join('/')}` : null,
        etims.internalData ? `Internal data: ${etims.internalData}` : null,
        `Signature: ${etims.signature}`,
        etims.signedAt ? `Signed: ${etims.signedAt}` : null,
      ].filter(Boolean) as string[];
      doc.fontSize(6.8).font(fontRegular).fillColor(mutedGray);
      lines.forEach((line, idx) => {
        doc.text(line, leftX + 10, afterTotalsY + 20 + idx * 11, { width: contentWidth - qrSize - 30, lineBreak: false, ellipsis: true });
      });
      if (etims.qrDataUrl) {
        const qrBuffer = Buffer.from(etims.qrDataUrl.split(',')[1] || '', 'base64');
        doc.image(qrBuffer, leftX + contentWidth - qrSize - 8, afterTotalsY + (boxH - qrSize) / 2, { width: qrSize, height: qrSize });
      }
      afterTotalsY += boxH + 10;
    }

    // Notes and Terms (Cleaned of any CR or Eth corruption)
    const cleanNotes = this.cleanText(data.notes);
    const cleanTerms = this.cleanText(data.terms);

    if (df.showNotes !== false && cleanNotes) {
      doc.fontSize(8.5).font(fontBold).fillColor(darkSlate).text(isInvoice ? 'Notes:' : 'Scope Notes:', leftX, afterTotalsY);
      afterTotalsY = doc.y + 2;
      doc.fontSize(8).font(fontRegular).fillColor(mutedGray);
      const noteLines = cleanNotes.split('\n');
      for (const line of noteLines) {
        doc.text(line, leftX, afterTotalsY, { width: contentWidth });
        afterTotalsY = doc.y + 1;
      }
      afterTotalsY += 6;
    }

    if (df.showTerms !== false && cleanTerms) {
      doc.fontSize(8.5).font(fontBold).fillColor(darkSlate).text(isInvoice ? 'Terms & Conditions:' : 'Quotation Terms & Validity:', leftX, afterTotalsY);
      afterTotalsY = doc.y + 2;
      doc.fontSize(8).font(fontRegular).fillColor(mutedGray);
      const termLines = cleanTerms.split('\n');
      for (const line of termLines) {
        doc.text(line, leftX, afterTotalsY, { width: contentWidth });
        afterTotalsY = doc.y + 1;
      }
    }

    doc.end();
  }

  /**
   * Helper to fetch logo buffer
   */
  private async getLogoBuffer(logoUrl?: string | null): Promise<Buffer | null> {
    if (!logoUrl) return null;
    try {
      if (logoUrl.startsWith('http://') || logoUrl.startsWith('https://')) {
        const response = await axios.get(logoUrl, { responseType: 'arraybuffer', timeout: 4000 });
        return Buffer.from(response.data);
      } else {
        const cleanPath = logoUrl.startsWith('/') ? logoUrl.slice(1) : logoUrl;
        const fullPath = path.join(process.cwd(), 'public', cleanPath);
        if (fs.existsSync(fullPath)) {
          return fs.readFileSync(fullPath);
        }
      }
    } catch {}
    return null;
  }
}

export const pdfService = new PdfService();
export default pdfService;
