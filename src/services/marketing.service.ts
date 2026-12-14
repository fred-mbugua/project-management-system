// ══════════════════════════════════════════════════════════════════════
// Marketing & SEO Service
// Builds SEO landing metadata, active pricing plans, XML sitemap & robots.txt
// ══════════════════════════════════════════════════════════════════════

import { appConfig } from '../config/app';
import { SubscriptionModel } from '../models/subscription.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { resolveUsdPrice } from '../utils/pricingCurrency';
import logger from '../utils/logger';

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
    return {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Can I invoice in US dollars, euros or another currency?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. You set a default currency for your workspace and can override it on any invoice or quotation. 160 world currencies are available, each formatted with its own symbol.',
          },
        },
        {
          '@type': 'Question',
          name: 'How do clients receive the payment link?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'From the invoice page, share the link by WhatsApp, SMS or email, or copy it anywhere you like. The client opens it, reviews the invoice, and pays by M-Pesa or card. The invoice balance updates once the payment is confirmed.',
          },
        },
        {
          '@type': 'Question',
          name: 'Can I see invoices and quotations from a long time ago?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. Your full history is kept from the first document you create. You can filter it, open any document, and download its PDF again at any time.',
          },
        },
        {
          '@type': 'Question',
          name: 'Do I need a subscription to make one invoice?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'No. You can create a single invoice or quotation and pay for that document alone by M-Pesa. Subscribe later if you need projects and team features.',
          },
        },
        {
          '@type': 'Question',
          name: 'Which calendars does it work with?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Connect Google Calendar directly. For Apple Calendar, Outlook, Thunderbird or Nextcloud, subscribe to your private calendar feed. You can also download a single event as an .ics file.',
          },
        },
        {
          '@type': 'Question',
          name: 'Can my team work on the same projects and invoices?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. Add team members to your workspace, choose what each one can view or manage, and limit them to specific projects if needed. The number of seats depends on your plan.',
          },
        },
        {
          '@type': 'Question',
          name: 'How is my data kept separate from other businesses?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Each organisation has its own isolated workspace. Access is controlled per module and per role, traffic is encrypted with TLS, passwords are hashed with bcrypt, and actions are recorded in an audit log.',
          },
        },
      ],
    };
  }

  static generateSitemapXml(): string {
    const baseUrl = this.getBaseUrl();
    const today = new Date().toISOString().split('T')[0];
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9
        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">
  <url>
    <loc>${baseUrl}/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${baseUrl}/free-invoice-generator</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${baseUrl}/free-quotation-generator</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${baseUrl}/free-project-management</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${baseUrl}/pricing</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/privacy-policy</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.6</priority>
  </url>
  <url>
    <loc>${baseUrl}/terms-of-service</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.6</priority>
  </url>
  <url>
    <loc>${baseUrl}/auth/register</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${baseUrl}/auth/login</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
</urlset>`;
  }

  static generateRobotsTxt(): string {
    const baseUrl = this.getBaseUrl();
    return `# Robots.txt for FreeStyle Code Technologies PM & ERP SaaS
User-agent: *
Allow: /
Allow: /free-invoice-generator
Allow: /free-quotation-generator
Allow: /free-project-management
Allow: /pricing
Allow: /privacy-policy
Allow: /terms-of-service
Allow: /auth/login
Allow: /auth/register
Allow: /manifest.json
Allow: /favicon.svg
Allow: /css/
Allow: /js/
Allow: /icons/

# Disallow indexing of private tenant data
Disallow: /dashboard/
Disallow: /admin/
Disallow: /projects/
Disallow: /invoices/
Disallow: /quotations/
Disallow: /clients/
Disallow: /team/
Disallow: /expenses/
Disallow: /accounting/
Disallow: /settings/
Disallow: /profile/
Disallow: /subscription/
Disallow: /audit-logs/
Disallow: /api/

Sitemap: ${baseUrl}/sitemap.xml
`;
  }
}

export default MarketingService;
