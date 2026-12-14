// ══════════════════════════════════════════════════════════════════════
// Media URL resolution
// Uploaded files are stored in the database as a storage path, not a full URL:
//   - Cloudflare R2 objects: bare key, e.g. "tenants/<id>/payment-proofs/x.png"
//   - Local disk fallback:   "/uploads/tenants/<id>/payment-proofs/x.png"
// The public domain (R2_PUBLIC_URL) is added only when a link is shown, so
// changing the domain never breaks links to files that were already uploaded.
// ══════════════════════════════════════════════════════════════════════

import appConfig from '../config/app';

function r2Base(): string {
  const { publicUrl, bucketName, accountId } = appConfig.r2;
  if (publicUrl) return publicUrl.replace(/\/+$/, '');
  return `https://${bucketName}.${accountId}.r2.cloudflarestorage.com`;
}

/**
 * Turn a stored file reference into a URL a browser can open.
 * Accepts bare R2 keys, local "/uploads/..." paths, data URIs and legacy full URLs.
 */
export function resolveMediaUrl<T extends string | null | undefined>(stored: T): T {
  if (!stored || typeof stored !== 'string') return stored;
  const value = stored.trim();
  if (!value) return stored;

  // Local paths and inline data are served as they are.
  if (value.startsWith('/') || value.startsWith('data:')) return value as T;

  if (/^https?:\/\//i.test(value)) {
    // Legacy rows that saved a full Cloudflare r2.dev URL: point them at the current domain.
    if (appConfig.r2.publicUrl) {
      try {
        const parsed = new URL(value);
        if (parsed.hostname.endsWith('.r2.dev')) {
          return `${r2Base()}${parsed.pathname}${parsed.search}` as T;
        }
      } catch {
        // fall through and return the value unchanged
      }
    }
    return value as T;
  }

  // Bare storage key → R2 public URL.
  return `${r2Base()}/${value.replace(/^\/+/, '')}` as T;
}

/**
 * Resolve the given columns in place on a query row (or array of rows) and return it.
 */
export function withMediaUrls<R>(rows: R, fields: string[]): R {
  const apply = (row: any) => {
    if (row && typeof row === 'object') {
      for (const f of fields) {
        if (f in row) row[f] = resolveMediaUrl(row[f]);
      }
    }
  };
  if (Array.isArray(rows)) rows.forEach(apply);
  else apply(rows);
  return rows;
}
