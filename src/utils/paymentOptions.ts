// ══════════════════════════════════════════════════════════════════════
// Tenant payment options shown on invoices & quotations
// Each option is a titled, rich-text block (bank transfer, bank paybill,
// till, etc.) that the tenant switches on or off individually.
// HTML is sanitised on save AND on render with a strict allowlist.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import sanitizeHtml from 'sanitize-html';

export interface PaymentOption {
  id: string;
  title: string;
  html: string;
  enabled: boolean;
}

/** An option ready to render: enabled, with sanitised HTML. */
export interface RenderablePaymentOption {
  title: string;
  html: string;
}

export interface MpesaPaymentLine {
  title: string;
  parts: Array<{ label: string; value: string }>;
}

export const MAX_PAYMENT_OPTIONS = 20;
const MAX_TITLE_LENGTH = 80;
const MAX_HTML_LENGTH = 6000;

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'a'],
  // rel/target are forced by the <a> transform below
  allowedAttributes: { a: ['href', 'rel', 'target'] },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  transformTags: {
    div: 'p',
    h1: 'p', h2: 'p', h3: 'p', h4: 'p', h5: 'p', h6: 'p',
    b: 'strong',
    i: 'em',
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer', target: '_blank' }),
  },
  disallowedTagsMode: 'discard',
};

/** Strict allowlist sanitiser for payment option bodies. */
export function sanitizePaymentOptionHtml(html: unknown): string {
  if (typeof html !== 'string' || !html.trim()) return '';
  const clean = sanitizeHtml(html.slice(0, MAX_HTML_LENGTH * 2), SANITIZE_OPTIONS);
  return clean
    .replace(/<p>(\s|&nbsp;|<br \/>)*<\/p>/g, '')
    .trim()
    .slice(0, MAX_HTML_LENGTH);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Convert legacy plain-text bank details into option HTML. */
export function plainTextToOptionHtml(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

function cleanTitle(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH) : '';
}

function hasVisibleText(html: string): boolean {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').trim().length > 0;
}

/**
 * Validate options posted from the settings form (JSON string or array).
 * Drops options with neither a title nor any visible text.
 */
export function parsePaymentOptionsInput(raw: unknown): PaymentOption[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  const seen = new Set<string>();
  const out: PaymentOption[] = [];
  for (const item of list.slice(0, MAX_PAYMENT_OPTIONS)) {
    if (!item || typeof item !== 'object') continue;
    const title = cleanTitle((item as any).title);
    const html = sanitizePaymentOptionHtml((item as any).html);
    if (!title && !hasVisibleText(html)) continue;
    let id = typeof (item as any).id === 'string' && /^[a-z0-9-]{6,40}$/i.test((item as any).id) ? (item as any).id : '';
    if (!id || seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    out.push({ id, title, html, enabled: (item as any).enabled !== false });
  }
  return out;
}

/** Normalise the stored JSONB value. Returns null when the column has never been set. */
export function normalizeStoredPaymentOptions(raw: unknown): PaymentOption[] | null {
  if (raw === null || raw === undefined) return null;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((o) => o && typeof o === 'object')
    .map((o: any) => ({
      id: String(o.id || ''),
      title: cleanTitle(o.title),
      html: sanitizePaymentOptionHtml(o.html),
      enabled: o.enabled !== false,
    }));
}

/**
 * Options to print on a document. `showPaymentOptions` is the tenant's master
 * switch (display field `showBankDetails`). Falls back to the legacy plain-text
 * bank details only when payment options have never been saved.
 */
export function resolveDocumentPaymentOptions(params: {
  paymentOptions: unknown;
  bankDetails?: string | null;
  showPaymentOptions?: boolean;
}): RenderablePaymentOption[] {
  if (params.showPaymentOptions === false) return [];
  const stored = normalizeStoredPaymentOptions(params.paymentOptions);
  if (stored === null) {
    const legacy = (params.bankDetails || '').trim();
    return legacy ? [{ title: 'Bank transfer', html: plainTextToOptionHtml(legacy) }] : [];
  }
  return stored
    .filter((o) => o.enabled && (o.title || hasVisibleText(o.html)))
    .map((o) => ({ title: o.title, html: o.html }));
}

/** Built-in M-Pesa line from the tenant's Daraja shortcode. Till numbers carry no account. */
export function buildMpesaPaymentLine(params: {
  shortcode?: string | null;
  shortcodeType?: string | null;
  reference?: string | null;
  referenceLabel?: string;
  show?: boolean;
}): MpesaPaymentLine | null {
  const shortcode = (params.shortcode || '').trim();
  if (params.show === false || !shortcode) return null;
  const isTill = String(params.shortcodeType || '').trim().toUpperCase() === 'TILL';
  if (isTill) {
    return { title: 'M-Pesa till', parts: [{ label: 'Till number', value: shortcode }] };
  }
  const parts = [{ label: 'Paybill', value: shortcode }];
  if (params.reference) parts.push({ label: params.referenceLabel || 'Account', value: params.reference });
  return { title: 'M-Pesa paybill', parts };
}

// ── Plain-text / PDFKit helpers ─────────────────────────────────────────

export interface PdfTextRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

export interface PdfTextLine {
  bullet: string | null;
  runs: PdfTextRun[];
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Turn sanitised option HTML into lines of styled runs for PDFKit.
 * Safe to tokenise with a regex because the input only ever contains the
 * small allowlisted tag set produced by sanitizePaymentOptionHtml.
 */
export function paymentOptionHtmlToLines(html: string): PdfTextLine[] {
  const clean = sanitizePaymentOptionHtml(html);
  const lines: PdfTextLine[] = [];
  let current: PdfTextLine = { bullet: null, runs: [] };
  let bold = 0;
  let italic = 0;
  const listStack: Array<{ ordered: boolean; n: number }> = [];

  const flush = () => {
    const text = current.runs.map((r) => r.text).join('').trim();
    if (text) {
      // trim leading/trailing whitespace across runs
      current.runs[0].text = current.runs[0].text.replace(/^\s+/, '');
      const last = current.runs[current.runs.length - 1];
      last.text = last.text.replace(/\s+$/, '');
      lines.push({ bullet: current.bullet, runs: current.runs.filter((r) => r.text) });
    }
    current = { bullet: null, runs: [] };
  };

  const tokenRe = /<(\/?)([a-z0-9]+)[^>]*>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(clean))) {
    if (m[3] !== undefined) {
      const text = decodeEntities(m[3]).replace(/\s+/g, ' ');
      if (text) current.runs.push({ text, bold: bold > 0, italic: italic > 0 });
      continue;
    }
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    switch (tag) {
      case 'strong':
      case 'b':
        bold += closing ? -1 : 1;
        break;
      case 'em':
      case 'i':
        italic += closing ? -1 : 1;
        break;
      case 'br':
        flush();
        break;
      case 'p':
        flush();
        break;
      case 'ul':
      case 'ol':
        flush();
        if (closing) listStack.pop();
        else listStack.push({ ordered: tag === 'ol', n: 0 });
        break;
      case 'li':
        flush();
        if (!closing) {
          const list = listStack[listStack.length - 1];
          if (list) {
            list.n += 1;
            current.bullet = list.ordered ? `${list.n}.` : '•';
          } else {
            current.bullet = '•';
          }
        }
        break;
      default:
        break;
    }
    bold = Math.max(0, bold);
    italic = Math.max(0, italic);
  }
  flush();
  return lines;
}

/** Single-line plain text (for compact receipts). */
export function paymentOptionHtmlToPlainText(html: string): string {
  return paymentOptionHtmlToLines(html)
    .map((l) => `${l.bullet ? l.bullet + ' ' : ''}${l.runs.map((r) => r.text).join('')}`)
    .join(' · ');
}
