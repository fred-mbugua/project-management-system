import fs from 'fs';
import path from 'path';

jest.mock('../src/models/subscription.model', () => ({ SubscriptionModel: {} }));
jest.mock('../src/models/platformSettings.model', () => ({ __esModule: true, default: {} }));

import { DocsService, addHeadingIds, slugify, htmlToText } from '../src/services/docs.service';
import { CONTEXTUAL_HELP, DOC_CATEGORIES } from '../src/docs';
import { isPrivatePath, seoHeaders } from '../src/middleware/seo';
import { MarketingService } from '../src/services/marketing.service';

describe('Help centre registry', () => {
  const articles = DocsService.getAllArticles();

  it('has unique category and article slugs', () => {
    const cats = DOC_CATEGORIES.map((c) => c.slug);
    expect(new Set(cats).size).toBe(cats.length);
    const urls = articles.map((a) => a.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('gives every article SEO-ready metadata', () => {
    for (const a of articles) {
      expect(a.title.length).toBeGreaterThan(5);
      expect(a.description.length).toBeGreaterThanOrEqual(60);
      expect(a.description.length).toBeLessThanOrEqual(170);
      expect(a.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(a.keywords.length).toBeGreaterThan(0);
      expect(a.readMinutes).toBeGreaterThanOrEqual(1);
    }
  });

  it('only links to articles and categories that exist', () => {
    const known = new Set<string>(['/docs']);
    DocsService.getCategories().forEach((c) => {
      known.add(c.url);
      c.articles.forEach((a) => known.add(a.url));
    });
    for (const a of articles) {
      for (const [, href] of a.html.matchAll(/href="(\/docs[^"#?]*)/g)) {
        expect({ article: a.url, href, ok: known.has(href) }).toEqual({ article: a.url, href, ok: true });
      }
      expect(DocsService.resolveRefs(a.related)).toHaveLength((a.related || []).length);
    }
  });

  it('maps every contextual help entry to a real page', () => {
    for (const h of CONTEXTUAL_HELP) {
      expect(DocsService.helpUrlForPath(h.prefix)).toBe(`/docs/${h.ref}`);
    }
    expect(DocsService.helpUrlForPath('/invoices/abc-123')).toBe('/docs/invoicing');
    expect(DocsService.helpUrlForPath('/invoices/new')).toBe('/docs/invoicing/create-an-invoice');
    expect(DocsService.helpUrlForPath('/settings/sms')).toBe('/docs/messaging/sms');
    expect(DocsService.helpUrlForPath('/invoicesx')).toBeNull();
    expect(DocsService.helpUrlForPath('/admin/tenants')).toBeNull();
  });
});

describe('Help centre helpers', () => {
  it('adds unique heading ids and builds a table of contents', () => {
    const { html, toc } = addHeadingIds('<h2>Steps</h2><p>x</p><h3>Pay &amp; go</h3><h2>Steps</h2>');
    expect(toc.map((t) => t.id)).toEqual(['steps', 'pay-go', 'steps-2']);
    expect(html).toContain('<h2 id="steps">');
    expect(html).toContain('<h3 id="pay-go">');
  });

  it('slugifies and strips HTML', () => {
    expect(slugify("What's new &amp; improved?")).toBe('whats-new-improved');
    expect(htmlToText('<p>Click <span>Save</span>.</p>')).toBe('Click Save.');
  });

  it('ranks title matches first and escapes snippets', () => {
    const results = DocsService.search('mpesa daraja');
    expect(results[0].url).toBe('/docs/payments/connect-mpesa-daraja');
    expect(DocsService.search('')).toEqual([]);
    const snip = DocsService.snippet('Use <b> & amp here', ['amp']);
    expect(snip).toBe('Use &lt;b&gt; &amp; <mark>amp</mark> here');
  });

  it('extracts FAQ entities for structured data', () => {
    const faq = DocsService.getArticle('troubleshooting', 'faq')!;
    const entities = DocsService.getFaqEntities(faq);
    expect(entities.length).toBeGreaterThan(5);
    expect(entities[0].question).not.toContain('#');
  });
});

describe('SEO', () => {
  it('marks private areas noindex and leaves public pages alone', () => {
    for (const p of ['/dashboard', '/invoices/1', '/pay/token', '/invite/x', '/uploads/a.png', '/e/u/t']) {
      expect(isPrivatePath(p)).toBe(true);
    }
    for (const p of ['/', '/docs', '/docs/invoicing', '/pricing', '/auth/login', '/expenses-guide', '/free-project-management']) {
      expect(isPrivatePath(p)).toBe(false);
    }
    const setHeader = jest.fn();
    const next = jest.fn();
    seoHeaders({ path: '/projects/1' } as any, { setHeader } as any, next);
    expect(setHeader).toHaveBeenCalledWith('X-Robots-Tag', 'noindex, nofollow');
    expect(next).toHaveBeenCalled();
  });

  it('lists every help page in the sitemap and keeps search out of robots', () => {
    const xml = MarketingService.generateSitemapXml();
    for (const a of DocsService.getAllArticles()) {
      expect(xml).toContain(`${a.url}</loc>`);
    }
    const robots = MarketingService.generateRobotsTxt();
    expect(robots).toContain('Allow: /docs');
    expect(robots).toContain('Disallow: /docs/search');
    expect(robots).toContain('Disallow: /pay');
    expect(robots).toContain('Disallow: /e/');
    expect(robots).toMatch(/Sitemap: .*\/sitemap\.xml/);
  });

  it('does not ship static robots.txt or sitemap.xml that would shadow the generated ones', () => {
    expect(fs.existsSync(path.join(process.cwd(), 'public', 'robots.txt'))).toBe(false);
    expect(fs.existsSync(path.join(process.cwd(), 'public', 'sitemap.xml'))).toBe(false);
  });
});
