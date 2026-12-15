// ══════════════════════════════════════════════════════════════════════
// Expense Controller (Thin HTTP Layer)
// ══════════════════════════════════════════════════════════════════════

import { Request, Response, NextFunction } from 'express';
import { ExpenseService } from '../services/expense.service';
import ActionLogService from '../services/actionLog.service';
import { AuditAction } from '../models/types';
import { extractPaginationParams, calculatePagination } from '../utils/pagination';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';

const expenseLogger = logger.child('ExpenseController');

const qs = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Flash an outcome's error and redirect; returns true when it handled the response. */
function handleFailure(req: Request, res: Response, outcome: { status: string; error?: string }, back: string): boolean {
  if (outcome.status === 'OK') return false;
  if (outcome.status === 'LOGIN_REQUIRED') {
    res.redirect('/auth/login');
    return true;
  }
  const message =
    outcome.status === 'NOT_FOUND'
      ? 'That expense record was not found.'
      : outcome.status === 'FORBIDDEN'
        ? 'You can only manage costs on projects assigned to you.'
        : outcome.error || 'The request could not be completed.';
  req.flash('error', message);
  res.redirect(back);
  return true;
}

function blockIfCancelled(req: Request, res: Response): boolean {
  if ((req as any).isSubscriptionCancelled) {
    req.flash('error', 'Your subscription is cancelled. Creating new transactions is disabled until your subscription is renewed.');
    res.redirect('/subscription/pay');
    return true;
  }
  return false;
}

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
      const filters = {
        ...params,
        category: qs(req.query.category),
        expenseType: qs(req.query.expenseType),
        paymentStatus: qs(req.query.paymentStatus),
        projectId: qs(req.query.projectId),
      };
      const result = await ExpenseService.listExpenses({
        user: req.user,
        tenantId,
        search: params.search,
        startDate: params.startDate || undefined,
        endDate: params.endDate || undefined,
        category: filters.category || undefined,
        expenseType: filters.expenseType || undefined,
        paymentStatus: filters.paymentStatus || undefined,
        projectId: filters.projectId || undefined,
        limit: params.limit,
        offset: params.offset,
      });

      const pagination = calculatePagination(result.total, params, req);

      res.render('pages/expenses/index', {
        title: 'Expenses',
        ...result,
        pagination,
        filters,
        formatKES,
      });
    } catch (error) {
      expenseLogger.error('Failed to list expenses', { error: String(error) });
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (blockIfCancelled(req, res)) return;
      const outcome = await ExpenseService.createExpense({ user: req.user, tenantId: req.tenantId, body: req.body || {} });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      if (outcome.status !== 'OK') return;

      await ActionLogService.record(req, {
        action: AuditAction.CREATE,
        entityType: outcome.kind === 'PLAN' ? 'EXPENSE_PLAN' : 'EXPENSE',
        entityId: outcome.id,
        description: outcome.kind === 'PLAN' ? `Created ongoing cost "${outcome.description}"` : `Recorded expense "${outcome.description}"`,
      });

      if (outcome.kind === 'PLAN') {
        req.flash(
          'success',
          outcome.accrued
            ? `Ongoing cost saved. ${outcome.accrued} completed period(s) were posted as expenses.`
            : 'Ongoing cost saved. Expenses will be posted automatically as each period completes.'
        );
      } else {
        req.flash('success', 'Expense recorded successfully.');
      }
      res.redirect('/expenses');
    } catch (error) {
      expenseLogger.error('Failed to create expense', { error: String(error) });
      next(error);
    }
  };

  showEdit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await ExpenseService.getExpenseForEdit({ user: req.user, tenantId: req.tenantId, expenseId: String(req.params.id) });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      if (outcome.status !== 'OK') return;
      res.render('pages/expenses/edit', { title: 'Edit expense', ...outcome });
    } catch (error) {
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await ExpenseService.updateExpense({ user: req.user, tenantId: req.tenantId, expenseId: id, body: req.body || {} });
      if (handleFailure(req, res, outcome, outcome.status === 'VALIDATION_ERROR' ? `/expenses/${encodeURIComponent(id)}/edit` : '/expenses')) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'EXPENSE',
        entityId: id,
        description: `Updated expense "${outcome.description}"`,
      });
      req.flash('success', 'Expense updated.');
      res.redirect('/expenses');
    } catch (error) {
      next(error);
    }
  };

  markPaid = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await ExpenseService.markExpensePaid({ user: req.user, tenantId: req.tenantId, expenseId: id, paidDate: qs(req.body?.paidDate) });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'EXPENSE',
        entityId: id,
        description: 'Marked expense as paid',
      });
      req.flash('success', 'Expense marked as paid.');
      res.redirect('/expenses');
    } catch (error) {
      next(error);
    }
  };

  delete = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await ExpenseService.deleteExpense({ user: req.user, tenantId: req.tenantId, expenseId: id });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'EXPENSE',
        entityId: id,
        description: `Deleted expense "${outcome.description}"`,
      });
      req.flash('success', 'Expense deleted.');
      res.redirect('/expenses');
    } catch (error) {
      next(error);
    }
  };

  // ── Ongoing cost plans ──────────────────────────────────────────────

  showEditPlan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await ExpenseService.getPlanForEdit({ user: req.user, tenantId: req.tenantId, planId: String(req.params.id) });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      if (outcome.status !== 'OK') return;
      res.render('pages/expenses/plan-edit', { title: 'Edit ongoing cost', ...outcome });
    } catch (error) {
      next(error);
    }
  };

  updatePlan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await ExpenseService.updatePlan({ user: req.user, tenantId: req.tenantId, planId: id, body: req.body || {} });
      if (handleFailure(req, res, outcome, outcome.status === 'VALIDATION_ERROR' ? `/expenses/plans/${encodeURIComponent(id)}/edit` : '/expenses')) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'EXPENSE_PLAN',
        entityId: id,
        description: `Updated ongoing cost "${outcome.description}"`,
      });
      req.flash('success', outcome.accrued ? `Ongoing cost updated. ${outcome.accrued} period(s) posted.` : 'Ongoing cost updated.');
      res.redirect('/expenses');
    } catch (error) {
      next(error);
    }
  };

  endPlan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await ExpenseService.endPlan({ user: req.user, tenantId: req.tenantId, planId: id, endDate: qs(req.body?.endDate) });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.UPDATE,
        entityType: 'EXPENSE_PLAN',
        entityId: id,
        description: `Set an end date on ongoing cost "${outcome.description}"`,
      });
      req.flash('success', outcome.accrued ? `End date set. ${outcome.accrued} final period(s) posted.` : 'End date set. The final period posts when that date is reached.');
      res.redirect('/expenses');
    } catch (error) {
      next(error);
    }
  };

  deletePlan = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = String(req.params.id);
      const outcome = await ExpenseService.deletePlan({ user: req.user, tenantId: req.tenantId, planId: id });
      if (handleFailure(req, res, outcome, '/expenses')) return;
      if (outcome.status !== 'OK') return;
      await ActionLogService.record(req, {
        action: AuditAction.DELETE,
        entityType: 'EXPENSE_PLAN',
        entityId: id,
        description: outcome.cancelled ? `Cancelled ongoing cost "${outcome.description}"` : `Deleted ongoing cost "${outcome.description}"`,
      });
      req.flash(
        'success',
        outcome.cancelled ? 'Ongoing cost cancelled. Expenses already posted were kept.' : 'Ongoing cost deleted.'
      );
      res.redirect('/expenses');
    } catch (error) {
      next(error);
    }
  };

  /** JSON: project costs flagged for quoting (used by the new-quotation form). */
  quotable = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const outcome = await ExpenseService.getQuotableCosts({ user: req.user, tenantId: req.tenantId, projectId: qs(req.query.projectId) });
      if (outcome.status !== 'OK') {
        res.status(outcome.status === 'FORBIDDEN' ? 403 : 404).json({ lines: [] });
        return;
      }
      res.json({ lines: outcome.lines });
    } catch (error) {
      next(error);
    }
  };
}

export default new ExpenseController();
