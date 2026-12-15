// ═══════════════════════════════════════════════════════════════════
// Marketing & SEO Controller (Thin HTTP Layer)
// ═══════════════════════════════════════════════════════════════════

import { Request, Response } from 'express';
import { MarketingService } from '../services/marketing.service';

export class MarketingController {
  home = async (req: Request, res: Response): Promise<void> => {
    if (req.session?.userId && req.query.public !== 'true') {
      res.redirect('/dashboard');
      return;
    }

    const [plans, payPerDoc] = await Promise.all([
      MarketingService.getActivePlans(),
      MarketingService.getPayPerDocPricing(),
    ]);
    const baseUrl = MarketingService.getBaseUrl();

    res.render('pages/marketing/index', {
      layout: 'layouts/public',
      title: 'Invoices, Quotation Generator & Gantt Project Management | PM & ERP SaaS',
      metaDescription: 'Create branded quotations and invoices in 160 currencies with 8 PDF templates, M-Pesa & card payment links, automated client emails, and interactive Gantt charts. Free 30-day trial, no card required.',
      metaKeywords: 'free invoices, free quotation generator, free invoice generator, online quotation maker, project management gantt chart, mpesa invoice payment link, multi currency invoicing saas',
      canonicalUrl: `${baseUrl}/`,
      ogImage: `${baseUrl}/images/screenshots/og-preview.png`,
      ogImageAlt: 'PM & ERP SaaS live dashboard showing projects, revenue collected, invoices and team tasks',
      activePage: 'home',
      faqSchema: MarketingService.getHomeFaqSchema(),
      plans,
      payPerDoc,
    });
  };

  freeInvoices = async (_req: Request, res: Response): Promise<void> => {
    const payPerDoc = await MarketingService.getPayPerDocPricing();
    const baseUrl = MarketingService.getBaseUrl();
    res.render('pages/marketing/invoices', {
      layout: 'layouts/public',
      title: 'Free Invoice Generator — Branded PDFs with M-Pesa & Card Payment Links',
      metaDescription: 'Create branded PDF invoices in 160 currencies with 8 templates and your logo. Share payment links by WhatsApp, SMS or email so clients pay via M-Pesa or Card. Start free for 30 days — no credit card required.',
      metaKeywords: 'free invoice generator, online invoice maker, pdf invoice generator, mpesa payment link invoice, multi currency vat invoice generator, whatsapp invoice link',
      canonicalUrl: `${baseUrl}/free-invoice-generator`,
      ogImage: `${baseUrl}/images/screenshots/og-preview.png`,
      ogImageAlt: 'PM & ERP SaaS online invoice generator with 8 branded templates and M-Pesa and Card payment links',
      activePage: 'invoices',
      faqSchema: MarketingService.getInvoicesFaqSchema(),
      payPerDoc,
    });
  };

  freeQuotations = async (_req: Request, res: Response): Promise<void> => {
    const payPerDoc = await MarketingService.getPayPerDocPricing();
    const baseUrl = MarketingService.getBaseUrl();
    res.render('pages/marketing/quotations', {
      layout: 'layouts/public',
      title: 'Free Quotation Generator — Create Branded PDF Quotes & Convert to Invoices',
      metaDescription: 'Create professional PDF quotations in 60 seconds with your logo, 8 templates, VAT math and 160 currencies. Convert approved quotes to payable invoices in one click. Free 30-day trial — no card required.',
      metaKeywords: 'free quotation generator, free quote maker online, pdf quotation generator, business estimate maker, proforma quote generator, convert quotation to invoice, kenya vat quotation template',
      canonicalUrl: `${baseUrl}/free-quotation-generator`,
      ogImage: `${baseUrl}/images/screenshots/og-preview.png`,
      ogImageAlt: 'PM & ERP SaaS free quotation generator showing branded PDF quote templates and one-click invoice conversion',
      activePage: 'quotations',
      faqSchema: MarketingService.getQuotationsFaqSchema(),
      payPerDoc,
    });
  };

  freeProjects = (_req: Request, res: Response): void => {
    const baseUrl = MarketingService.getBaseUrl();
    res.render('pages/marketing/projects', {
      layout: 'layouts/public',
      title: 'Project Management with Interactive Gantt Charts, Calendar Sync & Billing',
      metaDescription: 'Plan projects on a drag-and-drop Gantt chart, sync deadlines to Google, Apple and Outlook calendars, track own and client-issued equipment, and keep budgets beside client invoices.',
      metaKeywords: 'project management system, interactive gantt chart software, google calendar project sync, project asset register, client equipment tracking, project budget and invoicing',
      canonicalUrl: `${baseUrl}/free-project-management`,
      ogImage: `${baseUrl}/images/screenshots/og-preview.png`,
      ogImageAlt: 'PM & ERP SaaS interactive Gantt chart, operations calendar and team permissions workspace',
      activePage: 'projects',
      faqSchema: MarketingService.getProjectsFaqSchema(),
    });
  };

  pricing = async (_req: Request, res: Response): Promise<void> => {
    const [plans, payPerDoc] = await Promise.all([
      MarketingService.getActivePlans(),
      MarketingService.getPayPerDocPricing(),
    ]);
    const activeCur = res.locals.pricingCurrency === 'USD' ? 'USD' : 'KES';
    const baseUrl = MarketingService.getBaseUrl();

    res.render('pages/marketing/pricing', {
      layout: 'layouts/public',
      title: 'Pricing — 30-Day Free Trial Plans & Pay-Per-Document Invoices | PM & ERP SaaS',
      metaDescription: `Start free for 30 days with no credit card required. Simple monthly plans in ${activeCur} or pay per single invoice/quotation — every feature unlocked on every plan.`,
      metaKeywords: 'invoicing software pricing, quotation maker pricing, project management pricing, global invoicing saas, mpesa billing saas',
      canonicalUrl: `${baseUrl}/pricing`,
      ogImage: `${baseUrl}/images/screenshots/og-preview.png`,
      ogImageAlt: 'PM & ERP SaaS transparent workspace plans and pay-per-document pricing',
      activePage: 'pricing',
      faqSchema: MarketingService.getPricingFaqSchema(),
      plans,
      payPerDoc,
    });
  };

  privacyPolicy = (_req: Request, res: Response): void => {
    res.render('pages/marketing/privacy-policy', {
      layout: 'layouts/public',
      title: 'Privacy Policy | PM & ERP SaaS',
      metaDescription: 'Read the Privacy Policy for PM & ERP SaaS by Free Style Code Technologies, including how we collect, use, protect, and handle Google OAuth and Google Calendar data.',
      metaKeywords: 'privacy policy, data protection, google oauth privacy, google calendar api privacy, pm erp saas',
      canonicalUrl: `${MarketingService.getBaseUrl()}/privacy-policy`,
      activePage: 'privacy',
    });
  };

  termsOfService = (_req: Request, res: Response): void => {
    res.render('pages/marketing/terms-of-service', {
      layout: 'layouts/public',
      title: 'Terms of Service | PM & ERP SaaS',
      metaDescription: 'Read the Terms of Service governing your use of PM & ERP SaaS, multi-tenant project management, invoicing, payment integrations, and Google Calendar sync.',
      metaKeywords: 'terms of service, user agreement, saas terms, pm erp saas, freestyle code technologies',
      canonicalUrl: `${MarketingService.getBaseUrl()}/terms-of-service`,
      activePage: 'terms',
    });
  };

  sitemap = (_req: Request, res: Response): void => {
    res.header('Content-Type', 'application/xml; charset=utf-8');
    res.header('Cache-Control', 'public, max-age=86400');
    res.status(200).send(MarketingService.generateSitemapXml());
  };

  robots = (_req: Request, res: Response): void => {
    res.header('Content-Type', 'text/plain; charset=utf-8');
    res.header('Cache-Control', 'public, max-age=86400');
    res.status(200).send(MarketingService.generateRobotsTxt());
  };
}

export default new MarketingController();
