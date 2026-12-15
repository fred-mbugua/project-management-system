// ══════════════════════════════════════════════════════════════════════
// SEO response headers
// Private areas (tenant data, payment links, invitations, uploads) get
// "X-Robots-Tag: noindex" so search engines never index them, even when a
// link leaks or robots.txt is ignored. Public pages are left indexable.
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';

export const PRIVATE_PATH_PREFIXES = [
  '/dashboard',
  '/admin',
  '/projects',
  '/clients',
  '/invoices',
  '/quotations',
  '/expenses',
  '/assets',
  '/accounting',
  '/team',
  '/maintenance',
  '/calendar',
  '/settings',
  '/profile',
  '/subscription',
  '/audit-logs',
  '/notifications',
  '/workspace',
  '/invite',
  '/pay',
  '/e',
  '/api',
  '/uploads',
  '/auth/google',
  '/auth/logout',
  '/health',
];

export function isPrivatePath(pathname: string): boolean {
  return PRIVATE_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function seoHeaders(req: Request, res: Response, next: NextFunction): void {
  if (isPrivatePath(req.path)) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
  next();
}
