// ══════════════════════════════════════════════════════════════════════
// Global Search Controller - Thin HTTP Layer
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { SearchService, SEARCH_MIN_LENGTH } from '../services/search.service';
import logger from '../utils/logger';

const searchLogger = logger.child('SearchController');

function run(req: Request, limit: number) {
  return SearchService.search({
    user: req.user,
    tenantId: req.tenantId,
    term: req.query.q,
    limit,
    payPerDoc: Boolean((req as any).isPayPerDocMode),
    readOnly: Boolean((req as any).isSubscriptionRestricted) && !(req as any).subscriptionExempt,
  });
}

export class SearchController {
  /** Full results page (Enter in the top bar, or the search icon on phones). */
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await run(req, 10);
      res.render('pages/search/index', { title: 'Search', ...result, minLength: SEARCH_MIN_LENGTH });
    } catch (error) {
      searchLogger.error('Search page failed', { error: String(error) });
      next(error);
    }
  };

  /** Suggestions shown while typing. */
  suggest = async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'private, no-store');
    try {
      res.json({ success: true, ...(await run(req, 4)) });
    } catch (error) {
      searchLogger.error('Search suggestions failed', { error: String(error) });
      res.status(500).json({ success: false, message: 'Search is unavailable right now.' });
    }
  };
}

export default new SearchController();
