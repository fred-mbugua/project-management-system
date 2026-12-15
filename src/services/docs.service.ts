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

/** Who is reading. Restricted (platform admin) guides are included only when `admin` is true. */
export interface DocsVisibility {
  admin?: boolean;
}

interface Registry {
  /** Every category and article, including restricted ones. */
  allCategories: DocCategory[];
  allArticles: DocArticle[];
  /** Public view: what anonymous visitors, search engines and workspace users see. */
  publicCategories: DocCategory[];
  publicArticles: DocArticle[];
  byUrl: Map<string, DocArticle>;
}

function buildRegistry(): Registry {
  const allCategories: DocCategory[] = [];
  const allArticles: DocArticle[] = [];
  const byUrl = new Map<string, DocArticle>();

  for (const cat of DOC_CATEGORIES) {
    const catUrl = `${DOCS_BASE}/${cat.slug}`;
    const restricted = Boolean(cat.restricted);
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
        restricted,
      };
      byUrl.set(`${cat.slug}/${src.slug}`, article);
      return article;
    });
    const { articles: _omit, ...rest } = cat;
    allCategories.push({ ...rest, url: catUrl, articles: built });
    allArticles.push(...built);
  }
  return {
    allCategories,
    allArticles,
    publicCategories: allCategories.filter((c) => !c.restricted),
    publicArticles: allArticles.filter((a) => !a.restricted),
    byUrl,
  };
}

const registry = buildRegistry();

function visibleArticles(vis: DocsVisibility = {}): DocArticle[] {
  return vis.admin ? registry.allArticles : registry.publicArticles;
}

function canSee(article: DocArticle | undefined, vis: DocsVisibility = {}): article is DocArticle {
  return Boolean(article) && (!(article as DocArticle).restricted || Boolean(vis.admin));
}

export class DocsService {
  static readonly basePath = DOCS_BASE;

  /** Categories the reader may see. Public only unless `{ admin: true }`. */
  static getCategories(vis: DocsVisibility = {}): DocCategory[] {
    return vis.admin ? registry.allCategories : registry.publicCategories;
  }

  /** Articles the reader may see. Public only unless `{ admin: true }`. */
  static getAllArticles(vis: DocsVisibility = {}): DocArticle[] {
    return visibleArticles(vis);
  }

  /** Restricted (platform admin) categories, for showing them apart to admins. */
  static getRestrictedCategories(): DocCategory[] {
    return registry.allCategories.filter((c) => c.restricted);
  }

  static getCategory(slug: string, vis: DocsVisibility = {}): DocCategory | undefined {
    return DocsService.getCategories(vis).find((c) => c.slug === slug);
  }

  static getArticle(categorySlug: string, articleSlug: string, vis: DocsVisibility = {}): DocArticle | undefined {
    const article = registry.byUrl.get(`${categorySlug}/${articleSlug}`);
    return canSee(article, vis) ? article : undefined;
  }

  static getPopularArticles(vis: DocsVisibility = {}): DocArticle[] {
    return visibleArticles(vis).filter((a) => a.popular);
  }

  /** Resolves "category/slug" references to articles the reader may see, skipping the rest. */
  static resolveRefs(refs: string[] = [], vis: DocsVisibility = {}): DocArticle[] {
    return refs.map((r) => registry.byUrl.get(r)).filter((a): a is DocArticle => canSee(a, vis));
  }

  /** Previous / next article. Restricted guides only link among themselves, never into public pages' flow. */
  static getNeighbours(article: DocArticle, vis: DocsVisibility = {}): { prev?: DocArticle; next?: DocArticle } {
    const list = article.restricted ? registry.allArticles.filter((a) => a.restricted) : registry.publicArticles;
    if (article.restricted && !vis.admin) return {};
    const i = list.indexOf(article);
    return {
      prev: i > 0 ? list[i - 1] : undefined,
      next: i >= 0 && i < list.length - 1 ? list[i + 1] : undefined,
    };
  }

  /** Latest "updated" date across public articles (for sitemap lastmod of index pages). */
  static getLastUpdated(articles: DocArticle[] = registry.publicArticles): string {
    return articles.reduce((max, a) => (a.updated > max ? a.updated : max), '1970-01-01');
  }

  /**
   * Help page for an in-app path, e.g. "/invoices/123" → "/docs/invoicing".
   * Restricted guides are returned only when `{ admin: true }`.
   */
  static helpUrlForPath(pathname: string, vis: DocsVisibility = {}): string | null {
    const hit = CONTEXTUAL_HELP.find((h) => pathname === h.prefix || pathname.startsWith(`${h.prefix}/`));
    if (!hit) return null;
    const [cat, slug] = hit.ref.split('/');
    const exists = slug ? Boolean(DocsService.getArticle(cat, slug, vis)) : Boolean(DocsService.getCategory(cat, vis));
    return exists ? `${DOCS_BASE}/${hit.ref}` : null;
  }

  /** Compact index for instant search in the browser. */
  static getSearchIndex(vis: DocsVisibility = {}): Array<Record<string, string>> {
    return visibleArticles(vis).map((a) => ({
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
  static search(query: string, limit = 25, vis: DocsVisibility = {}): DocSearchResult[] {
    const q = query.toLowerCase().trim().slice(0, 100);
    if (!q) return [];
    const terms = q.split(/\s+/).filter((t) => t.length > 1);
    if (!terms.length) return [];

    const results: DocSearchResult[] = [];
    for (const a of visibleArticles(vis)) {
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
