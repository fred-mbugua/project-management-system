// ══════════════════════════════════════════════════════════════════════
// Expense Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { ExpenseService } from '../services/expense.service';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';

const expenseLogger = logger.child('ExpenseController');

export class ExpenseController {
  index = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const isSuper = req.user?.role === 'SUPER_ADMIN';
      const tenantId = req.tenantId;
      if (!tenantId && !isSuper) {
        res.redirect('/auth/login');
        return;
      }

      const params = extractPaginationParams(req, 10);
      const result = await ExpenseService.listExpenses({
        user: req.user,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        category: (req.query.category as string) || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(result.total, params, req);

      res.render('pages/expenses/index', {
        title: 'Expenses',
        expenses: result.expenses,
        projects: result.projects,
        categories: result.categories,
        stats: result.stats,
        pagination,
        filters: { ...params, category: req.query.category },
        formatKES,
      });
    } catch (error) {
      expenseLogger.error('Failed to list expenses', { error: String(error) });
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if ((req as any).isSubscriptionCancelled) {
        req.flash('error', 'Your subscription is cancelled. Creating new transactions is disabled until your subscription is renewed.');
        res.redirect('/subscription/pay');
        return;
      }

      const result = await ExpenseService.createExpense({
        user: req.user,
        tenantId: req.tenantId,
        body: req.body,
      });

      if (!result.success) {
        if (result.redirectToLogin) {
          res.redirect('/auth/login');
          return;
        }
        req.flash('error', result.error || 'Failed to record expense.');
        res.redirect('/expenses');
        return;
      }

      req.flash('success', 'Expense recorded successfully.');
      res.redirect('/expenses');
    } catch (error) {
      expenseLogger.error('Failed to create expense', { error: String(error) });
      next(error);
    }
  };
}

export default new ExpenseController();
