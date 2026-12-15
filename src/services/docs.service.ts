// ══════════════════════════════════════════════════════════════════════
// Help Centre (Documentation) Service
// Builds the article registry once at start-up: heading ids, table of
// contents, plain text for search, reading time, prev/next and lookups.
// ══════════════════════════════════════════════════════════════════════

import { DOC_CATEGORIES, CONTEXTUAL_HELP } from '../docs';
import { DocArticle, DocCategory, DocHeading, DocSearchResult } from '../docs/types';

const DOCS_BASE = '/docs';
const WORDS_PER_MINUTE = 200;

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
  '&middot;': '·',
  '&rarr;': '→',
  '&ndash;': '–',
  '&mdash;': '—',
  '&hellip;': '…',
};

export function decodeEntities(text: string): string {
  return text.replace(/&[a-z#0-9]+;/gi, (m) => ENTITIES[m] ?? m);
}

export function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,:;!?)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .trim();
}

export function slugify(text: string): string {
  return decodeEntities(text)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Adds unique ids to <h2>/<h3> and returns the headings for the table of contents. */
export function addHeadingIds(html: string): { html: string; toc: DocHeading[] } {
  const toc: DocHeading[] = [];
  const used = new Set<string>();
  const out = html.replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (_m, level: string, inner: string) => {
    const text = htmlToText(inner);
    let id = slugify(text) || 'section';
    let n = 2;
    while (used.has(id)) id = `${slugify(text)}-${n++}`;
    used.add(id);
    toc.push({ id, text, level: Number(level) as 2 | 3 });
    return `<h${level} id="${id}">${inner}<a class="doc-anchor" href="#${id}" aria-label="Link to this section">#</a></h${level}>`;
  });
  return { html: out, toc };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function buildRegistry(): { categories: DocCategory[]; articles: DocArticle[]; byUrl: Map<string, DocArticle> } {
  const categories: DocCategory[] = [];
  const articles: DocArticle[] = [];
  const byUrl = new Map<string, DocArticle>();

  for (const cat of DOC_CATEGORIES) {
    const catUrl = `${DOCS_BASE}/${cat.slug}`;
    const built: DocArticle[] = cat.articles.map((src) => {
      const { html, toc } = addHeadingIds(src.body.trim());
      const plainText = htmlToText(html.replace(/<a class="doc-anchor"[^>]*>#<\/a>/g, ''));
      const wordCount = plainText.split(' ').filter(Boolean).length;
      const article: DocArticle = {
        ...src,
        categorySlug: cat.slug,
        categoryTitle: cat.title,
        url: `${catUrl}/${src.slug}`,
        html,
        toc,
        plainText,
        wordCount,
        readMinutes: Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)),
      };
      byUrl.set(`${cat.slug}/${src.slug}`, article);
      return article;
    });
    const { articles: _omit, ...rest } = cat;
    categories.push({ ...rest, url: catUrl, articles: built });
    articles.push(...built);
  }
  return { categories, articles, byUrl };
}

const registry = buildRegistry();

export class DocsService {
  static readonly basePath = DOCS_BASE;

  static getCategories(): DocCategory[] {
    return registry.categories;
  }

  static getAllArticles(): DocArticle[] {
    return registry.articles;
  }

  static getCategory(slug: string): DocCategory | undefined {
    return registry.categories.find((c) => c.slug === slug);
  }

  static getArticle(categorySlug: string, articleSlug: string): DocArticle | undefined {
    return registry.byUrl.get(`${categorySlug}/${articleSlug}`);
  }

  static getPopularArticles(): DocArticle[] {
    return registry.articles.filter((a) => a.popular);
  }

  /** Resolves "category/slug" references to articles, skipping unknown ones. */
  static resolveRefs(refs: string[] = []): DocArticle[] {
    return refs.map((r) => registry.byUrl.get(r)).filter((a): a is DocArticle => Boolean(a));
  }

  static getNeighbours(article: DocArticle): { prev?: DocArticle; next?: DocArticle } {
    const i = registry.articles.indexOf(article);
    return {
      prev: i > 0 ? registry.articles[i - 1] : undefined,
      next: i >= 0 && i < registry.articles.length - 1 ? registry.articles[i + 1] : undefined,
    };
  }

  /** Latest "updated" date across all articles (for sitemap lastmod of index pages). */
  static getLastUpdated(articles: DocArticle[] = registry.articles): string {
    return articles.reduce((max, a) => (a.updated > max ? a.updated : max), '1970-01-01');
  }

  /** Help page for an in-app path, e.g. "/invoices/123" → "/docs/invoicing". */
  static helpUrlForPath(pathname: string): string | null {
    const hit = CONTEXTUAL_HELP.find((h) => pathname === h.prefix || pathname.startsWith(`${h.prefix}/`));
    if (!hit) return null;
    const isArticle = hit.ref.includes('/');
    const exists = isArticle ? registry.byUrl.has(hit.ref) : Boolean(DocsService.getCategory(hit.ref));
    return exists ? `${DOCS_BASE}/${hit.ref}` : null;
  }

  /** Compact index for instant search in the browser. */
  static getSearchIndex(): Array<Record<string, string>> {
    return registry.articles.map((a) => ({
      t: a.title,
      u: a.url,
      d: a.description,
      c: a.categoryTitle,
      k: a.keywords.join(' '),
      h: a.toc.map((h) => h.text).join(' · '),
      x: a.plainText,
    }));
  }

  /** Server-side search, used without JavaScript and for /docs/search?q=. */
  static search(query: string, limit = 25): DocSearchResult[] {
    const q = query.toLowerCase().trim().slice(0, 100);
    if (!q) return [];
    const terms = q.split(/\s+/).filter((t) => t.length > 1);
    if (!terms.length) return [];

    const results: DocSearchResult[] = [];
    for (const a of registry.articles) {
      const title = a.title.toLowerCase();
      const keywords = a.keywords.join(' ').toLowerCase();
      const headings = a.toc.map((h) => h.text).join(' ').toLowerCase();
      const desc = a.description.toLowerCase();
      const body = a.plainText.toLowerCase();

      let score = 0;
      let matchedAll = true;
      for (const t of terms) {
        let s = 0;
        if (title.includes(t)) s += 10;
        if (keywords.includes(t)) s += 6;
        if (headings.includes(t)) s += 4;
        if (desc.includes(t)) s += 3;
        if (body.includes(t)) s += 1;
        if (s === 0) matchedAll = false;
        score += s;
      }
      if (title.includes(q)) score += 15;
      if (keywords.includes(q)) score += 8;
      if (!matchedAll) score = Math.floor(score / 3);
      if (score > 0) {
        results.push({
          title: a.title,
          url: a.url,
          description: a.description,
          category: a.categoryTitle,
          snippet: DocsService.snippet(a.plainText, terms),
          score,
        });
      }
    }
    return results.sort((x, y) => y.score - x.score).slice(0, limit);
  }

  /** A short excerpt around the first match, HTML-escaped with matches wrapped in <mark>. */
  static snippet(text: string, terms: string[], radius = 90): string {
    const lower = text.toLowerCase();
    let pos = -1;
    for (const t of terms) {
      const p = lower.indexOf(t);
      if (p >= 0 && (pos < 0 || p < pos)) pos = p;
    }
    if (pos < 0) return '';
    const start = Math.max(0, pos - radius);
    const end = Math.min(text.length, pos + radius * 1.5);
    const excerpt = text.slice(start, end);
    // Split on matches first, then escape each piece, so highlighting never breaks an HTML entity.
    const pattern = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    const out = excerpt
      .split(pattern)
      .map((piece, i) => (i % 2 === 1 ? `<mark>${escapeHtml(piece)}</mark>` : escapeHtml(piece)))
      .join('');
    return `${start > 0 ? '…' : ''}${out}${end < text.length ? '…' : ''}`;
  }

  /** FAQPage entities from articles that use the qa() helper. */
  static getFaqEntities(article: DocArticle): Array<{ question: string; answer: string }> {
    const out: Array<{ question: string; answer: string }> = [];
    const re = /<div class="doc-qa"><h3[^>]*>([\s\S]*?)<\/h3><div class="doc-qa-answer">([\s\S]*?)<\/div><\/div>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(article.html))) {
      out.push({
        question: htmlToText(m[1].replace(/<a class="doc-anchor"[^>]*>#<\/a>/g, '')),
        answer: htmlToText(m[2]),
      });
    }
    return out;
  }
}

export default DocsService;
