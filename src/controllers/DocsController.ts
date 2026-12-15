// ══════════════════════════════════════════════════════════════════════
// Help Centre (Documentation) Controller — public, indexable pages
// /docs, /docs/:category, /docs/:category/:article, /docs/search
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { DocsService, DocsVisibility } from '../services/docs.service';
import { MarketingService } from '../services/marketing.service';
import { DocCategory } from '../docs/types';

const SITE_NAME = 'PM & ERP SaaS';
const HELP_NAME = 'Help Centre';

type Crumb = { name: string; url: string };

/** Restricted guides are shown only to signed-in platform admins. */
export function docsVisibility(req: Request): DocsVisibility {
  return { admin: req.user?.role === 'SUPER_ADMIN' };
}

/**
 * Pages that may show restricted guides must never be stored by shared caches,
 * and restricted pages must never be indexed.
 */
function markPrivate(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

/**
 * Router middleware: works out who is reading and tells the views. Runs after optionalAuth.
 */
export function docsAudience(req: Request, res: Response, next: NextFunction): void {
  const vis = docsVisibility(req);
  res.locals.docsIsPlatformAdmin = Boolean(vis.admin);
  // Admins load a separate, uncached index so a cached public copy is never reused for them, or theirs for others.
  res.locals.docsIndexUrl = vis.admin ? '/docs/search-index.json?scope=admin' : '/docs/search-index.json';
  res.vary('Cookie');
  if (vis.admin) res.setHeader('Cache-Control', 'private, no-store');
  next();
}

function breadcrumbSchema(base: string, crumbs: Crumb[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: `${base}${c.url}`,
    })),
  };
}

function publisher(base: string): Record<string, unknown> {
  return {
    '@type': 'Organization',
    name: 'Free Style Code Technologies',
    url: `${base}/`,
    logo: { '@type': 'ImageObject', url: `${base}/icons/icon-512x512.png` },
  };
}

export class DocsController {
  index = (req: Request, res: Response): void => {
    const vis = docsVisibility(req);
    const base = MarketingService.getBaseUrl();
    const categories = DocsService.getCategories();
    const crumbs: Crumb[] = [
      { name: 'Home', url: '/' },
      { name: HELP_NAME, url: '/docs' },
    ];

    res.render('pages/docs/index', {
      layout: 'layouts/public',
      title: `${HELP_NAME}: Guides for Invoicing, Payments & Projects | ${SITE_NAME}`,
      metaDescription:
        'Step-by-step guides for invoices, quotations, M-Pesa and card payments, Gantt project management, recurring billing, team permissions and more.',
      metaKeywords:
        'help centre, documentation, user guide, how to create invoice, mpesa daraja setup, gantt chart guide, recurring invoices, quotation to invoice',
      canonicalUrl: `${base}/docs`,
      activePage: 'docs',
      categories,
      adminCategories: vis.admin ? DocsService.getRestrictedCategories() : [],
      popular: DocsService.getPopularArticles(),
      articleCount: DocsService.getAllArticles().length,
      breadcrumbs: crumbs,
      structuredData: [
        breadcrumbSchema(base, crumbs),
        {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: `${SITE_NAME} ${HELP_NAME}`,
          url: `${base}/docs`,
          description: 'Guides and answers for every workflow in PM & ERP SaaS.',
          isPartOf: { '@id': `${base}/#website` },
          hasPart: categories.map((c) => ({ '@type': 'CollectionPage', name: c.title, url: `${base}${c.url}` })),
        },
      ],
    });
  };

  category = (req: Request, res: Response, next: NextFunction): void => {
    const vis = docsVisibility(req);
    const category = DocsService.getCategory(String(req.params.category), vis);
    if (!category) {
      next();
      return;
    }
    const base = MarketingService.getBaseUrl();
    const crumbs: Crumb[] = [
      { name: 'Home', url: '/' },
      { name: HELP_NAME, url: '/docs' },
      { name: category.title, url: category.url },
    ];
    const restricted = Boolean(category.restricted);
    if (restricted) markPrivate(res);

    res.render('pages/docs/category', {
      layout: 'layouts/public',
      title: `${category.title} Guides | ${SITE_NAME} ${HELP_NAME}`,
      metaDescription: category.description,
      metaKeywords: category.articles.flatMap((a) => a.keywords.slice(0, 2)).join(', '),
      canonicalUrl: `${base}${category.url}`,
      robots: restricted ? 'noindex, nofollow' : undefined,
      activePage: 'docs',
      category,
      restricted,
      categories: DocsService.getCategories(vis),
      breadcrumbs: crumbs,
      structuredData: restricted ? [] : [
        breadcrumbSchema(base, crumbs),
        {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: category.title,
          url: `${base}${category.url}`,
          description: category.description,
          mainEntity: {
            '@type': 'ItemList',
            itemListElement: category.articles.map((a, i) => ({
              '@type': 'ListItem',
              position: i + 1,
              url: `${base}${a.url}`,
              name: a.title,
            })),
          },
        },
      ],
    });
  };

  article = (req: Request, res: Response, next: NextFunction): void => {
    const vis = docsVisibility(req);
    const article = DocsService.getArticle(String(req.params.category), String(req.params.article), vis);
    if (!article) {
      next();
      return;
    }
    const restricted = article.restricted;
    if (restricted) markPrivate(res);
    const base = MarketingService.getBaseUrl();
    const category = DocsService.getCategory(article.categorySlug, vis) as DocCategory;
    const crumbs: Crumb[] = [
      { name: 'Home', url: '/' },
      { name: HELP_NAME, url: '/docs' },
      { name: category.title, url: category.url },
      { name: article.title, url: article.url },
    ];
    const faq = DocsService.getFaqEntities(article);

    const structuredData: Record<string, unknown>[] = [
      breadcrumbSchema(base, crumbs),
      {
        '@context': 'https://schema.org',
        '@type': 'TechArticle',
        headline: article.title,
        description: article.description,
        url: `${base}${article.url}`,
        mainEntityOfPage: { '@type': 'WebPage', '@id': `${base}${article.url}` },
        datePublished: article.updated,
        dateModified: article.updated,
        wordCount: article.wordCount,
        timeRequired: `PT${article.readMinutes}M`,
        articleSection: category.title,
        keywords: article.keywords.join(', '),
        inLanguage: 'en',
        image: `${base}/icons/icon-512x512.png`,
        author: publisher(base),
        publisher: publisher(base),
        about: { '@type': 'SoftwareApplication', name: SITE_NAME, applicationCategory: 'BusinessApplication' },
      },
    ];
    if (faq.length && !restricted) {
      structuredData.push({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faq.map((f) => ({
          '@type': 'Question',
          name: f.question,
          acceptedAnswer: { '@type': 'Answer', text: f.answer },
        })),
      });
    }

    res.render('pages/docs/article', {
      layout: 'layouts/public',
      title: `${article.title} | ${SITE_NAME} ${HELP_NAME}`,
      metaDescription: article.description,
      metaKeywords: article.keywords.join(', '),
      canonicalUrl: `${base}${article.url}`,
      robots: restricted ? 'noindex, nofollow' : undefined,
      activePage: 'docs',
      ogType: 'article',
      articleModified: article.updated,
      article,
      category,
      restricted,
      categories: DocsService.getCategories(vis),
      related: DocsService.resolveRefs(article.related, vis),
      ...DocsService.getNeighbours(article, vis),
      breadcrumbs: crumbs,
      structuredData: restricted ? [] : structuredData,
    });
  };

  search = (req: Request, res: Response): void => {
    const raw = typeof req.query.q === 'string' ? req.query.q : '';
    const query = raw.trim().slice(0, 100);
    const base = MarketingService.getBaseUrl();
    const vis = docsVisibility(req);
    const results = query ? DocsService.search(query, 25, vis) : [];

    res.render('pages/docs/search', {
      layout: 'layouts/public',
      title: query ? `Search results for “${query}” | ${HELP_NAME}` : `Search the ${HELP_NAME} | ${SITE_NAME}`,
      metaDescription: `Search ${SITE_NAME} guides for invoices, payments, projects and more.`,
      canonicalUrl: `${base}/docs/search`,
      robots: 'noindex, follow',
      activePage: 'docs',
      query,
      results,
      categories: DocsService.getCategories(vis),
      popular: DocsService.getPopularArticles(),
      breadcrumbs: [
        { name: 'Home', url: '/' },
        { name: HELP_NAME, url: '/docs' },
        { name: 'Search', url: '/docs/search' },
      ],
    });
  };

  searchIndex = (req: Request, res: Response): void => {
    const vis = docsVisibility(req);
    res.setHeader('X-Robots-Tag', 'noindex');
    if (vis.admin && req.query.scope === 'admin') {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(DocsService.getSearchIndex(vis));
      return;
    }
    // The public index is identical for everyone (admins included), so it can be cached.
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.removeHeader('Vary');
    res.json(DocsService.getSearchIndex());
  };
}

export default new DocsController();
