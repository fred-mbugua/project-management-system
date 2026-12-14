// ══════════════════════════════════════════════════════════════════════
// Accounting Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { AccountingService } from '../services/accounting.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';

const accLogger = logger.child('AccountingController');

export class AccountingController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 10);
      const overview = await AccountingService.getOverview({
        isSuper,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(overview.totalPayments, params, req);

      res.render('pages/accounting/index', {
        title: 'Accounting & tax reports',
        metrics: overview.metrics,
        methodBreakdown: overview.methodBreakdown,
        recentPayments: overview.recentPayments,
        pagination,
        filters: params,
        formatKES,
      });
    } catch (error) {
      accLogger.error('Failed to load accounting overview', { error: String(error) });
      next(error);
    }
  };
}

export default new AccountingController();
