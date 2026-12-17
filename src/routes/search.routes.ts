// ══════════════════════════════════════════════════════════════════════
// Global Search Routes
// Open to every signed-in user; SearchService applies module permissions.
// ══════════════════════════════════════════════════════════════════════

import { Router, Request, Response, NextFunction } from 'express';
import searchController from '../controllers/SearchController';
import { requireAuth } from '../middleware/auth';
import { resolveTenant } from '../middleware/tenant';
import { rateLimit } from '../middleware/rateLimit';

const router = Router();

const searchLimiter = rateLimit({
  name: 'global-search-user',
  store: 'memory',
  windowSeconds: 60,
  max: 120,
  key: (req) => req.user?.id || null,
  message: 'You are searching too quickly. Please wait a moment and try again.',
});

/** Background requests get a 401, so an expired session never makes login return to raw JSON. */
function requireSessionJson(req: Request, res: Response, next: NextFunction): void {
  if (!req.session?.userId) {
    res.status(401).json({ success: false, message: 'Please sign in again to search.' });
    return;
  }
  next();
}

/** Guests invited to a project have no organization: they search their shared projects only. */
function resolveTenantIfAny(req: Request, res: Response, next: NextFunction): void {
  if (req.user && !req.user.tenantId && req.user.role !== 'SUPER_ADMIN') {
    next();
    return;
  }
  void resolveTenant(req, res, next);
}

router.get('/suggest', requireSessionJson, requireAuth, searchLimiter, resolveTenantIfAny, searchController.suggest);
router.get('/', requireAuth, searchLimiter, resolveTenantIfAny, searchController.index);

export default router;
