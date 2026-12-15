// ══════════════════════════════════════════════════════════════════════
// Marketing & SEO Service
// Builds SEO landing metadata, active pricing plans, XML sitemap & robots.txt
// ══════════════════════════════════════════════════════════════════════

import { appConfig } from '../config/app';
import { SubscriptionModel } from '../models/subscription.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { resolveUsdPrice } from '../utils/pricingCurrency';
import logger from '../utils/logger';
import { DocsService } from './docs.service';
import { PRIVATE_PATH_PREFIXES } from '../middleware/seo';

const marketingLogger = logger.child('MarketingService');

export class MarketingService {
  static getBaseUrl(): string {
    return appConfig.appUrl.replace(/\/$/, '');
  }

  static async getActivePlans(): Promise<any[]> {
    try {
      const [plans, settings] = await Promise.all([
        SubscriptionModel.findAllActivePlans(),
        PlatformPaymentSettingsModel.getSettings(),
      ]);
      const rate = settings.paypalExchangeRate || 130;
      return plans.map((plan) => ({
        ...plan,
        usdPrice: resolveUsdPrice(plan.price || plan.monthlyPrice, plan.priceUsd, rate, 1),
      }));
    } catch (err) {
      marketingLogger.warn('Error fetching subscription plans for marketing page', { error: String(err) });
      return [];
    }
  }

  static async getPayPerDocPricing(): Promise<{
    enabled: boolean;
    invoicePrice: number;
    quotationPrice: number;
    invoicePriceUsd: number;
    quotationPriceUsd: number;
    exchangeRate: number;
    freeEmails: number;
    freeWhatsapp: number;
  } | null> {
    try {
      const settings = await PlatformPaymentSettingsModel.getSettings();
      const rate = settings.paypalExchangeRate || 130;
      const invoicePrice = Number(settings.payPerInvoicePrice) || 0;
      const quotationPrice = Number(settings.payPerQuotationPrice) || 0;
      return {
        enabled: settings.payPerDocEnabled !== false,
        invoicePrice,
        quotationPrice,
        invoicePriceUsd: resolveUsdPrice(invoicePrice, settings.payPerInvoicePriceUsd, rate, 0.1),
        quotationPriceUsd: resolveUsdPrice(quotationPrice, settings.payPerQuotationPriceUsd, rate, 0.1),
        exchangeRate: rate,
        freeEmails: Number(settings.payPerDocFreeEmails) || 0,
        freeWhatsapp: Number(settings.payPerDocFreeWhatsapp) || 0,
      };
    } catch (err) {
      marketingLogger.warn('Error fetching pay-per-document pricing for marketing page', { error: String(err) });
      return null;
    }
  }

  static getHomeFaqSchema(): Record<string, any> {
    return this.buildFaqSchema([
      [
        'Can I invoice in US dollars, euros, pounds or Kenyan shillings?',
        'Yes. You set a default currency for your workspace and can override it on any invoice or quotation. All 160 world currencies are available, each formatted with its own symbol.',
      ],
      [
        'How do clients receive and pay the payment link?',
        'From the invoice page, share the link by WhatsApp, SMS or email, or dispatch it directly through the platform. Your client opens it on phone or desktop, reviews the line items, downloads the PDF, and pays by M-Pesa STK Push, Paybill/Till or card. The balance updates automatically once payment confirms.',
      ],
      [
        'Can I see invoices and quotations from months or years ago?',
        'Yes. Your complete history is preserved from day one. Filter by client, project, date range or status, open any document, and download its PDF or payment receipt again at any time.',
      ],
      [
        'Do I need a credit card or subscription to try it?',
        'No credit card is required. Every plan starts with a full 30-day free trial. If you only ever need a single invoice or quotation without subscribing, you can also pay per individual document.',
      ],
      [
        'Which calendars does it work with?',
        'Connect Google Calendar directly with one-click OAuth sync. For Apple Calendar, Outlook, Thunderbird or Nextcloud, subscribe to your private iCal feed or export any event as an .ics file.',
      ],
      [
        'Can my team work on the same projects and invoices?',
        'Yes. Add team members to your workspace, choose module-by-module permissions (projects, invoices, quotations, expenses, accounting), and restrict contractors or developers to only their assigned projects when needed.',
      ],
      [
        'How is my company data kept private and secure?',
        'Every organisation gets an isolated workspace with strict role-based access control, TLS encryption in transit, bcrypt password hashing, encrypted payment gateway credentials, and an immutable audit log of key actions.',
      ],
    ]);
  }

  static getQuotationsFaqSchema(): Record<string, any> {
    return this.buildFaqSchema([
      [
        'Is the quotation generator free to start?',
        'Yes. Every new workspace starts with a full 30-day free trial with unlimited quotations, invoices, PDF downloads and all 8 templates — no credit card required. After your trial, you can pick a monthly plan or pay only per individual document.',
      ],
      [
        'Can I add my company logo, colours, tax ID and VAT?',
        'Yes. Upload your logo, enter your company address and tax PIN/ID, and pick your brand colour once in settings. On every quotation you can choose 16% VAT (tax-exclusive or tax-inclusive), 0% exempt, or non-VAT, and switch across all 8 templates anytime.',
      ],
      [
        'How do I convert an approved quotation into an invoice?',
        'Open any quotation and click "Convert to invoice". The platform creates a linked invoice with the exact client, currency, line items, tax configuration and notes — ready to send with an M-Pesa or card payment link in seconds.',
      ],
      [
        'Can I create quotations in USD, GBP, EUR, UGX or other currencies?',
        'Yes. All 160 active world currencies are built in, including KES, USD, EUR, GBP, UGX, TZS, RWF, NGN, ZAR and AED. Set a default for your workspace and override the currency per quotation whenever you quote an international client.',
      ],
      [
        'Will my quotations be saved so I can edit or download them later?',
        'Yes. Unlike one-off browser quote forms that wipe your work when you close the page, every quotation is saved in your searchable workspace history so you can revise quantities, update validity dates, or re-download the PDF months later.',
      ],
      [
        'Can I send a quotation without creating a client profile first?',
        'Yes. Use "Quick / new client" right inside the quotation form to type a walk-in client’s name, email and phone immediately, or select from your saved client directory.',
      ],
    ]);
  }

  static getInvoicesFaqSchema(): Record<string, any> {
    return this.buildFaqSchema([
      [
        'Is the online invoice generator free to start?',
        'Yes. Every new workspace starts with a full 30-day free trial with unlimited invoices, quotations, all 8 templates and payment links — no credit card needed. After the trial, subscribe to a monthly plan or use pay-per-document.',
      ],
      [
        'How do M-Pesa and card payment links work?',
        'Every invoice automatically gets a unique checkout URL. Share it by WhatsApp, SMS or email; your client opens it, sees the breakdown, and pays via M-Pesa STK Push, Paybill/Till or card. Once confirmed, the invoice balance updates and a PDF receipt is ready immediately.',
      ],
      [
        'Can I handle 16% VAT inclusive, VAT exclusive and zero-rated exports?',
        'Yes. Choose 16% VAT (exclusive or inclusive), Exempt (0%), or Non-VAT on each invoice. Export invoices in USD, EUR or GBP can be marked zero-rated/exempt with your bank SWIFT or IBAN details shown neatly on the PDF.',
      ],
      [
        'Can I record partial payments and send individual receipts?',
        'Yes. Whether a client pays a 50% deposit via M-Pesa or bank transfer, the invoice updates to Partially Paid, logs the receipt number, lets you download or email an individual payment receipt, and generates a consolidated final receipt once settled in full.',
      ],
    ]);
  }

  static getProjectsFaqSchema(): Record<string, any> {
    return this.buildFaqSchema([
      [
        'Can I export the Gantt chart to send to clients or stakeholders?',
        'Yes. Export any project Gantt chart directly from the toolbar as PDF (auto-fit, landscape or A3), high-resolution PNG/JPEG, scalable SVG, Excel (.xlsx), CSV, JSON or Microsoft Project (.xml).',
      ],
      [
        'Can I restrict contractors or developers to only their assigned projects?',
        'Yes. Every team member has a Project Scope setting ("All projects" or "Assigned only") plus granular module permissions, so contractors can manage their tasks without viewing company revenue, invoices or other clients.',
      ],
      [
        'How do projects connect to quotations and invoices?',
        'Link any quotation, invoice or supplier expense to a project. The project header immediately shows Budget vs. % Invoiced and Unpaid Balance, so you always know whether work is staying profitable.',
      ],
      [
        'Can I track equipment a client lends us for a project?',
        'Yes. Add it as an asset issued by the client, with its tag, serial number, condition and expected return date. You can record it before the client is in the system, and it links when you add them. When the work ends, record the return and who received it back.',
      ],
      [
        'Does Google Calendar sync work for invoices and tasks too?',
        'Yes. Choose which categories sync (Projects, Tasks, Invoice due dates, Maintenance renewals and Custom events) to Google Calendar or your private Apple Calendar / Outlook iCal subscription link.',
      ],
    ]);
  }

  static getPricingFaqSchema(): Record<string, any> {
    return this.buildFaqSchema([
      [
        'Do I have to enter a credit card or M-Pesa details to start the trial?',
        'No. Create your account with Google or email and start your 30-day trial immediately with zero payment details required upfront.',
      ],
      [
        'What happens to my quotations and invoices when the 30-day trial ends?',
        'Nothing is deleted. Your workspace switches cleanly to view-only until you activate a monthly plan, and you can still generate individual pay-per-document invoices or quotations anytime.',
      ],
      [
        'Can I pay in USD from outside Kenya, or KES inside Kenya?',
        'Yes. Kenyan teams can pay smoothly via M-Pesa STK Push or Paybill, while international teams can pay in USD by Visa/Mastercard or PayPal.',
      ],
      [
        'Can I upgrade or cancel my plan later?',
        'Yes. Upgrade when you add more team members or active projects, or cancel anytime directly inside workspace settings — no phone calls or lock-in contracts.',
      ],
    ]);
  }

  private static buildFaqSchema(items: Array<[string, string]>): Record<string, any> {
    return {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: items.map(([question, answer]) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: answer,
        },
      })),
    };
  }

  static generateSitemapXml(): string {
    const baseUrl = this.getBaseUrl();
    const today = new Date().toISOString().split('T')[0];
    type Entry = { path: string; lastmod: string; changefreq: string; priority: string };

    const entries: Entry[] = [
      { path: '/', lastmod: today, changefreq: 'daily', priority: '1.0' },
      { path: '/free-invoice-generator', lastmod: today, changefreq: 'weekly', priority: '0.9' },
      { path: '/free-quotation-generator', lastmod: today, changefreq: 'weekly', priority: '0.9' },
      { path: '/free-project-management', lastmod: today, changefreq: 'weekly', priority: '0.9' },
      { path: '/pricing', lastmod: today, changefreq: 'weekly', priority: '0.8' },
      { path: '/auth/register', lastmod: today, changefreq: 'monthly', priority: '0.8' },
      { path: '/auth/login', lastmod: today, changefreq: 'monthly', priority: '0.5' },
      { path: '/privacy-policy', lastmod: today, changefreq: 'monthly', priority: '0.4' },
      { path: '/terms-of-service', lastmod: today, changefreq: 'monthly', priority: '0.4' },
      // Help centre
      { path: '/docs', lastmod: DocsService.getLastUpdated(), changefreq: 'weekly', priority: '0.8' },
    ];
    for (const cat of DocsService.getCategories()) {
      entries.push({ path: cat.url, lastmod: DocsService.getLastUpdated(cat.articles), changefreq: 'weekly', priority: '0.7' });
      for (const a of cat.articles) {
        entries.push({ path: a.url, lastmod: a.updated, changefreq: 'monthly', priority: a.popular ? '0.7' : '0.6' });
      }
    }

    const urls = entries
      .map(
        (e) => `  <url>
    <loc>${baseUrl}${e.path}</loc>
    <lastmod>${e.lastmod}</lastmod>
    <changefreq>${e.changefreq}</changefreq>
    <priority>${e.priority}</priority>
  </url>`
      )
      .join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`;
  }

  static generateRobotsTxt(): string {
    const baseUrl = this.getBaseUrl();
    const privatePaths = PRIVATE_PATH_PREFIXES.filter((p) => p !== '/health')
      .map((p) => `Disallow: ${p.length <= 2 ? `${p}/` : p}`)
      .join('\n');
    return `# Robots.txt for FreeStyle Code Technologies PM & ERP SaaS
User-agent: *
Allow: /
Allow: /free-invoice-generator
Allow: /free-quotation-generator
Allow: /free-project-management
Allow: /pricing
Allow: /docs
Allow: /docs/
Allow: /privacy-policy
Allow: /terms-of-service
Allow: /auth/login
Allow: /auth/register
Allow: /manifest.json
Allow: /favicon.svg
Allow: /css/
Allow: /js/
Allow: /icons/
Allow: /images/

# Search result pages are thin duplicates of the guides themselves
Disallow: /docs/search

# Private tenant data, payment links, invitations and uploads
${privatePaths}

Sitemap: ${baseUrl}/sitemap.xml
`;
  }
}

export default MarketingService;
