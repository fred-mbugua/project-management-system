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
      title: 'Invoice & Quotation Generator with Gantt Project Management | PM & ERP SaaS',
      metaDescription: 'Create invoices and quotations in any currency with 8 templates and your brand colours. Send payment links by WhatsApp, SMS or email, plan projects on a Gantt chart, and sync deadlines to your calendar.',
      metaKeywords: 'free invoices, free quotations generator, free invoice generator, free project management system, online invoicing software, quotation maker, mpesa billing, erp saas, project tracker',
      canonicalUrl: `${baseUrl}/`,
      activePage: 'home',
      faqSchema: MarketingService.getHomeFaqSchema(),
      plans,
      payPerDoc,
    });
  };

  freeInvoices = async (_req: Request, res: Response): Promise<void> => {
    const payPerDoc = await MarketingService.getPayPerDocPricing();
    res.render('pages/marketing/invoices', {
      layout: 'layouts/public',
      title: 'Free Invoices & Online Invoice Generator | PDF Maker with M-Pesa',
      metaDescription: 'Create invoices in any of 160 currencies, choose from 8 templates and your own colours, and send payment links by WhatsApp, SMS or email. Clients pay by M-Pesa or card.',
      metaKeywords: 'free invoices, free invoice generator, create invoice online, pdf invoice maker, kenya mpesa invoice, vat invoice generator',
      canonicalUrl: `${MarketingService.getBaseUrl()}/free-invoice-generator`,
      activePage: 'invoices',
      payPerDoc,
    });
  };

  freeQuotations = async (_req: Request, res: Response): Promise<void> => {
    const payPerDoc = await MarketingService.getPayPerDocPricing();
    res.render('pages/marketing/quotations', {
      layout: 'layouts/public',
      title: 'Free Quotations Generator & Online Quote Maker | PM & ERP SaaS',
      metaDescription: 'Create branded quotations in any currency with validity dates, 8 templates and custom colours. Convert accepted quotes into invoices in one step, or pay for a single quotation by M-Pesa.',
      metaKeywords: 'free quotations generator, quote maker, business estimate generator, online quotation software, convert quote to invoice',
      canonicalUrl: `${MarketingService.getBaseUrl()}/free-quotation-generator`,
      activePage: 'quotations',
      payPerDoc,
    });
  };

  freeProjects = (_req: Request, res: Response): void => {
    res.render('pages/marketing/projects', {
      layout: 'layouts/public',
      title: 'Project Management with Gantt Charts & Calendar Sync | PM & ERP SaaS',
      metaDescription: 'Plan projects on a drag-and-drop Gantt chart, sync deadlines to Google Calendar, Apple Calendar or Outlook, and bring your team in with role and project-level permissions.',
      metaKeywords: 'gantt chart software, project management system, google calendar sync, task tracking, team collaboration, project budget tracker',
      canonicalUrl: `${MarketingService.getBaseUrl()}/free-project-management`,
      activePage: 'projects',
    });
  };

  pricing = async (_req: Request, res: Response): Promise<void> => {
    const [plans, payPerDoc] = await Promise.all([
      MarketingService.getActivePlans(),
      MarketingService.getPayPerDocPricing(),
    ]);
    const activeCur = res.locals.pricingCurrency === 'USD' ? 'USD' : 'KES';

    res.render('pages/marketing/pricing', {
      layout: 'layouts/public',
      title: 'Pricing | Plans and Pay-per-Document Invoices & Quotations | PM & ERP SaaS',
      metaDescription: `Monthly plans in ${activeCur} with a 30-day trial, or pay per document. Every plan includes all templates, all currencies, Gantt charts and calendar sync.`,
      metaKeywords: 'invoicing software pricing, project management pricing, saas subscription plans, global invoicing saas, mpesa billing saas',
      canonicalUrl: `${MarketingService.getBaseUrl()}/pricing`,
      activePage: 'pricing',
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
