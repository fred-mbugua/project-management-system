// ══════════════════════════════════════════════════════════════════════
// Help Centre / Documentation Types
// Articles are written as HTML strings in src/docs/content/*.ts and
// served publicly under /docs for users and search engines.
// ══════════════════════════════════════════════════════════════════════

export interface DocArticleSource {
  /** URL segment inside its category, e.g. "create-an-invoice". */
  slug: string;
  /** Page heading and the main part of the <title>. */
  title: string;
  /** Meta description and card summary. Aim for 120–160 characters. */
  description: string;
  /** Extra search terms people might type (synonyms, error messages). */
  keywords: string[];
  /** Last meaningful content change (YYYY-MM-DD). Used for sitemap lastmod. */
  updated: string;
  /** Article body as HTML. Use <h2>/<h3> for sections; ids are added automatically. */
  body: string;
  /** Related articles as "category/slug". */
  related?: string[];
  /** Where this workflow lives in the app, shown as an "Open in app" button. */
  appLink?: { href: string; label: string };
  /** Featured on the help centre home page. */
  popular?: boolean;
}

export interface DocCategorySource {
  slug: string;
  title: string;
  description: string;
  /** Unicons class without the "uil-" prefix, e.g. "receipt". */
  icon: string;
  /**
   * Set to "platform-admin" for guides only signed-in platform admins may read.
   * Restricted categories are left out of the sitemap, public search and navigation.
   */
  restricted?: 'platform-admin';
  articles: DocArticleSource[];
}

export interface DocHeading {
  id: string;
  text: string;
  level: 2 | 3;
}

export interface DocArticle extends DocArticleSource {
  categorySlug: string;
  categoryTitle: string;
  url: string;
  html: string;
  toc: DocHeading[];
  plainText: string;
  wordCount: number;
  readMinutes: number;
  /** True when the article belongs to a restricted (platform admin) category. */
  restricted: boolean;
}

export interface DocCategory extends Omit<DocCategorySource, 'articles'> {
  url: string;
  articles: DocArticle[];
}

export interface DocSearchResult {
  title: string;
  url: string;
  description: string;
  category: string;
  snippet: string;
  score: number;
}
