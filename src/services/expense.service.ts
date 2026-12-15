// ══════════════════════════════════════════════════════════════════════
// Expense Management Service
// One-off/hourly entries, ongoing expense plans (accrued by the worker),
// and project costs offered to quotations.
// ══════════════════════════════════════════════════════════════════════

import { ExpenseModel, ExpensePlanModel, toIsoDate } from '../models/expense.model';
import { ProjectModel } from '../models/project.model';
import { TenantModel } from '../models/tenant.model';
import { BillingBasis, ExpenseCategory, ExpensePlan, ExpenseType } from '../models/types';
import { isAssignedProjectsOnly } from '../middleware/rbac';
import {
  BILLING_BASIS_LABELS,
  BILLING_UNIT_LABELS,
  EXPENSE_TYPE_LABELS,
  parseExpenseForm,
  parsePlanForm,
} from '../utils/expenseForm';
import {
  duePeriods,
  isIsoDate,
  plannedQuantity,
  PlanBillingBasis,
  priceEntry,
  quoteUnitPrice,
} from '../utils/expensePeriods';
import logger from '../utils/logger';

const expLogger = logger.child('ExpenseService');

export const todayIso = (): string => toIsoDate(new Date()) as string;

type Outcome<T = {}> = ({ status: 'OK' } & T) | { status: 'VALIDATION_ERROR' | 'NOT_FOUND' | 'FORBIDDEN' | 'LOGIN_REQUIRED'; error?: string };

/** Project guard: must belong to the tenant, and to the user when they are limited to assigned projects. */
export async function checkProjectAccess(user: any, tenantId: string, projectId: string | null | undefined): Promise<string | null> {
  const scoped = user ? isAssignedProjectsOnly(user) : false;
  if (!projectId) {
    return scoped ? 'Choose one of your assigned projects.' : null;
  }
  if (!(await ExpenseModel.projectBelongsToTenant(projectId, tenantId))) {
    return 'The selected project was not found.';
  }
  if (scoped && !(await ProjectModel.isUserAssignedToProject(projectId, user.id))) {
    return 'You can only record costs on projects assigned to you.';
  }
  return null;
}

/** Whether a scoped user may touch an existing record on this project. */
export async function canTouchRecord(user: any, projectId: string | null | undefined): Promise<boolean> {
  if (!user || !isAssignedProjectsOnly(user)) return true;
  if (!projectId) return false;
  return ProjectModel.isUserAssignedToProject(projectId, user.id);
}

async function resolveWriteTenant(user: any, tenantId?: string): Promise<string | undefined> {
  if (tenantId) return tenantId;
  if (user?.role === 'SUPER_ADMIN') return (await TenantModel.findFirstActiveId()) || undefined;
  return undefined;
}

export class ExpenseService {
  static formOptions() {
    return {
      categories: Object.values(ExpenseCategory),
      expenseTypes: Object.values(ExpenseType),
      billingBases: Object.values(BillingBasis),
      expenseTypeLabels: EXPENSE_TYPE_LABELS,
      billingBasisLabels: BILLING_BASIS_LABELS,
      billingUnitLabels: BILLING_UNIT_LABELS,
    };
  }

  static async listExpenses(params: {
    user: any;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    category?: string;
    expenseType?: string;
    paymentStatus?: string;
    projectId?: string;
    limit: number;
    offset: number;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;
    const statsTenantId = params.tenantId || null;
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;
    const opts = this.formOptions();

    const [paginated, projects, stats, plans] = await Promise.all([
      ExpenseModel.findPaginated({
        tenantId: filterTenantId,
        scopedUserId,
        search: params.search,
        startDate: params.startDate && isIsoDate(params.startDate) ? params.startDate : undefined,
        endDate: params.endDate && isIsoDate(params.endDate) ? params.endDate : undefined,
        category: opts.categories.includes(params.category as any) ? params.category : undefined,
        expenseType: opts.expenseTypes.includes(params.expenseType as any) ? params.expenseType : undefined,
        paymentStatus: params.paymentStatus === 'PAID' || params.paymentStatus === 'UNPAID' ? params.paymentStatus : undefined,
        projectId: params.projectId || undefined,
        limit: params.limit,
        offset: params.offset,
      }),
      ExpenseModel.findSelectableProjects(statsTenantId, scopedUserId),
      ExpenseModel.getStats(statsTenantId),
      statsTenantId ? ExpensePlanModel.listForTenant(statsTenantId, scopedUserId) : Promise.resolve([]),
    ]);

    return {
      expenses: paginated.rows,
      total: paginated.total,
      projects,
      stats,
      plans,
      today: todayIso(),
      ...opts,
    };
  }

  /**
   * Create from the expense form. recurring=on with a per day/week/month/year
   * basis creates an ongoing plan instead of a single entry.
   */
  static async createExpense(params: {
    user: any;
    tenantId?: string;
    body: Record<string, any>;
    /** Set when the cost is recorded from an asset. */
    assetId?: string | null;
  }): Promise<Outcome<{ kind: 'EXPENSE' | 'PLAN'; id: string; description: string; accrued?: number }>> {
    const tenantId = await resolveWriteTenant(params.user, params.tenantId);
    if (!tenantId) return { status: 'LOGIN_REQUIRED' };

    const recurring = ['on', 'true', '1'].includes(String(params.body.recurring || '').toLowerCase());
    if (recurring) {
      const parsed = parsePlanForm(params.body);
      if (!parsed.ok) return { status: 'VALIDATION_ERROR', error: parsed.error };
      const projectError = await checkProjectAccess(params.user, tenantId, parsed.value.projectId);
      if (projectError) return { status: 'VALIDATION_ERROR', error: projectError };

      const plan = await ExpensePlanModel.create(tenantId, params.user?.id || null, { ...parsed.value, assetId: params.assetId || null });
      // Back-dated plans post their completed periods straight away.
      const accrued = await this.accruePlan(plan.id);
      return { status: 'OK', kind: 'PLAN', id: plan.id, description: plan.description, accrued };
    }

    const parsed = parseExpenseForm(params.body, todayIso());
    if (!parsed.ok) return { status: 'VALIDATION_ERROR', error: parsed.error };
    const projectError = await checkProjectAccess(params.user, tenantId, parsed.value.projectId);
    if (projectError) return { status: 'VALIDATION_ERROR', error: projectError };

    const created = await ExpenseModel.create({
      ...parsed.value,
      tenantId,
      createdById: params.user?.id || null,
      assetId: params.assetId || null,
    });
    return { status: 'OK', kind: 'EXPENSE', id: created.id, description: created.description };
  }

  /** Validate an expense/plan body without saving (lets the asset form fail before anything is created). */
  static validateExpenseBody(body: Record<string, any>): string | null {
    const recurring = ['on', 'true', '1'].includes(String(body.recurring || '').toLowerCase());
    const parsed = recurring ? parsePlanForm(body) : parseExpenseForm(body, todayIso());
    return parsed.ok ? null : parsed.error;
  }

  static async getExpenseForEdit(params: { user: any; tenantId?: string; expenseId: string }) {
    if (!params.tenantId) return { status: 'NOT_FOUND' as const };
    const expense = await ExpenseModel.findByIdForTenant(params.expenseId, params.tenantId);
    if (!expense) return { status: 'NOT_FOUND' as const };
    if (!(await canTouchRecord(params.user, expense.projectId))) return { status: 'FORBIDDEN' as const };
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const [projects, quoted] = await Promise.all([
      ExpenseModel.findSelectableProjects(params.tenantId, isScoped ? params.user.id : null),
      ExpenseModel.isQuoted(expense.id),
    ]);
    const values = { ...expense, expenseDate: toIsoDate(expense.expenseDate) };
    return { status: 'OK' as const, expense, values, projects, quoted, today: todayIso(), ...this.formOptions() };
  }

  static async updateExpense(params: {
    user: any;
    tenantId?: string;
    expenseId: string;
    body: Record<string, any>;
  }): Promise<Outcome<{ description: string }>> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const existing = await ExpenseModel.findByIdForTenant(params.expenseId, params.tenantId);
    if (!existing) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, existing.projectId))) return { status: 'FORBIDDEN' };

    const body = { ...params.body };
    if (existing.planId) {
      // Fields fixed by the plan are disabled in the form; supply them so validation sees real values.
      Object.assign(body, {
        billingBasis: existing.billingBasis,
        amount: String(existing.amount),
        unitRate: existing.unitRate != null ? String(existing.unitRate) : '',
        quantity: existing.quantity != null ? String(existing.quantity) : '',
        vatAmount: String(existing.vatAmount),
        expenseDate: toIsoDate(existing.expenseDate),
        projectId: existing.projectId || '',
      });
    }
    const parsed = parseExpenseForm(body, todayIso());
    if (!parsed.ok) return { status: 'VALIDATION_ERROR', error: parsed.error };
    const projectError = await checkProjectAccess(params.user, params.tenantId, parsed.value.projectId);
    if (projectError) return { status: 'VALIDATION_ERROR', error: projectError };

    const value = { ...parsed.value };
    if (existing.planId) {
      // Accrued entries keep the plan's amounts and period; only bookkeeping fields change.
      Object.assign(value, {
        billingBasis: existing.billingBasis,
        amount: existing.amount,
        vatAmount: existing.vatAmount,
        unitRate: existing.unitRate,
        quantity: existing.quantity,
        periodStart: existing.periodStart,
        periodEnd: existing.periodEnd,
        expenseDate: toIsoDate(existing.expenseDate),
        projectId: existing.projectId,
      });
    }
    const updated = await ExpenseModel.update(existing.id, params.tenantId, value);
    if (!updated) return { status: 'NOT_FOUND' };
    return { status: 'OK', description: updated.description };
  }

  static async markExpensePaid(params: { user: any; tenantId?: string; expenseId: string; paidDate?: string }): Promise<Outcome> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const existing = await ExpenseModel.findByIdForTenant(params.expenseId, params.tenantId);
    if (!existing) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, existing.projectId))) return { status: 'FORBIDDEN' };
    const paidDate = params.paidDate && isIsoDate(params.paidDate) ? params.paidDate : todayIso();
    await ExpenseModel.markPaid(existing.id, params.tenantId, paidDate);
    return { status: 'OK' };
  }

  static async deleteExpense(params: { user: any; tenantId?: string; expenseId: string }): Promise<Outcome<{ description: string }>> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const existing = await ExpenseModel.findByIdForTenant(params.expenseId, params.tenantId);
    if (!existing) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, existing.projectId))) return { status: 'FORBIDDEN' };
    if (existing.planId) {
      return { status: 'VALIDATION_ERROR', error: 'This entry was posted by an ongoing cost plan. Cancel or delete the plan instead.' };
    }
    await ExpenseModel.delete(existing.id, params.tenantId);
    return { status: 'OK', description: existing.description };
  }

  // ── Plans ─────────────────────────────────────────────────────────────

  static async getPlanForEdit(params: { user: any; tenantId?: string; planId: string }) {
    if (!params.tenantId) return { status: 'NOT_FOUND' as const };
    const plan = await ExpensePlanModel.findByIdForTenant(params.planId, params.tenantId);
    if (!plan) return { status: 'NOT_FOUND' as const };
    if (!(await canTouchRecord(params.user, plan.projectId))) return { status: 'FORBIDDEN' as const };
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const projects = await ExpenseModel.findSelectableProjects(params.tenantId, isScoped ? params.user.id : null);
    return {
      status: 'OK' as const,
      plan,
      projects,
      locked: Boolean(plan.accruedThrough),
      today: todayIso(),
      ...this.formOptions(),
    };
  }

  static async updatePlan(params: { user: any; tenantId?: string; planId: string; body: Record<string, any> }): Promise<Outcome<{ description: string; accrued: number }>> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const plan = await ExpensePlanModel.findByIdForTenant(params.planId, params.tenantId);
    if (!plan || plan.status === 'CANCELLED') return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, plan.projectId))) return { status: 'FORBIDDEN' };

    const body = { ...params.body };
    if (plan.accruedThrough) {
      // Posted entries fix the rate, basis and start; keep them so validation sees real values.
      Object.assign(body, {
        billingBasis: plan.billingBasis,
        unitRate: String(plan.unitRate),
        units: String(plan.units),
        vatRate: String(plan.vatRate),
        startDate: plan.startDate,
      });
    }
    const parsed = parsePlanForm(body);
    if (!parsed.ok) return { status: 'VALIDATION_ERROR', error: parsed.error };
    if (plan.accruedThrough && parsed.value.endDate && parsed.value.endDate < plan.accruedThrough) {
      return {
        status: 'VALIDATION_ERROR',
        error: `Costs are already posted up to ${plan.accruedThrough}. The end date cannot be earlier than that.`,
      };
    }
    const projectError = await checkProjectAccess(params.user, params.tenantId, parsed.value.projectId);
    if (projectError) return { status: 'VALIDATION_ERROR', error: projectError };

    const reopen = plan.status === 'ENDED' && (!parsed.value.endDate || !plan.accruedThrough || parsed.value.endDate > plan.accruedThrough);
    const updated = await ExpensePlanModel.update(plan.id, params.tenantId, parsed.value, reopen ? 'ACTIVE' : plan.status);
    if (!updated) return { status: 'NOT_FOUND' };
    const accrued = await this.accruePlan(plan.id);
    return { status: 'OK', description: updated.description, accrued };
  }

  /** End an ongoing plan on a date; the final period posts as soon as that date is reached. */
  static async endPlan(params: { user: any; tenantId?: string; planId: string; endDate?: string }): Promise<Outcome<{ description: string; accrued: number }>> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const plan = await ExpensePlanModel.findByIdForTenant(params.planId, params.tenantId);
    if (!plan || plan.status !== 'ACTIVE') return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, plan.projectId))) return { status: 'FORBIDDEN' };

    const endDate = params.endDate && isIsoDate(params.endDate) ? params.endDate : todayIso();
    if (endDate < plan.startDate) return { status: 'VALIDATION_ERROR', error: 'The end date cannot be before the start date.' };
    if (plan.accruedThrough && endDate < plan.accruedThrough) {
      return { status: 'VALIDATION_ERROR', error: `Costs are already posted up to ${plan.accruedThrough}.` };
    }
    await ExpensePlanModel.setStatus(plan.id, params.tenantId, 'ACTIVE', endDate);
    const accrued = await this.accruePlan(plan.id);
    return { status: 'OK', description: plan.description, accrued };
  }

  /**
   * Delete a plan. Without posted entries it is removed; with entries it is
   * cancelled so the posted history stays in the books.
   */
  static async deletePlan(params: { user: any; tenantId?: string; planId: string }): Promise<Outcome<{ description: string; cancelled: boolean }>> {
    if (!params.tenantId) return { status: 'NOT_FOUND' };
    const plan = await ExpensePlanModel.findByIdForTenant(params.planId, params.tenantId);
    if (!plan) return { status: 'NOT_FOUND' };
    if (!(await canTouchRecord(params.user, plan.projectId))) return { status: 'FORBIDDEN' };
    const entries = await ExpensePlanModel.countEntries(plan.id);
    if (entries > 0) {
      await ExpensePlanModel.setStatus(plan.id, params.tenantId, 'CANCELLED');
      return { status: 'OK', description: plan.description, cancelled: true };
    }
    await ExpensePlanModel.delete(plan.id, params.tenantId);
    return { status: 'OK', description: plan.description, cancelled: false };
  }

  // ── Accrual ───────────────────────────────────────────────────────────

  /** Post due periods of one plan as dated expense entries. Returns entries created. */
  static async accruePlan(planId: string, asOf: string = todayIso()): Promise<number> {
    return ExpensePlanModel.withAccrualLock(planId, 0, async (plan, client) => {
      const periods = duePeriods({
        basis: plan.billingBasis as PlanBillingBasis,
        startDate: plan.startDate,
        endDate: plan.endDate || null,
        accruedThrough: plan.accruedThrough || null,
        asOf,
      });
      if (periods.length === 0) {
        if (plan.endDate && plan.accruedThrough && plan.accruedThrough >= plan.endDate) {
          await ExpensePlanModel.setAccruedThrough(plan.id, plan.accruedThrough, true, client);
        }
        return 0;
      }

      for (const period of periods) {
        const { amount, vatAmount } = priceEntry(plan.unitRate, plan.units, period.quantity, plan.vatRate);
        await ExpenseModel.create(
          {
            tenantId: plan.tenantId,
            projectId: plan.projectId,
            category: plan.category,
            expenseType: plan.expenseType,
            billingBasis: plan.billingBasis,
            description: plan.description,
            amount,
            vatAmount,
            taxDeductible: vatAmount > 0,
            unitRate: plan.unitRate,
            quantity: Math.round(period.quantity * plan.units * 100) / 100,
            periodStart: period.start,
            periodEnd: period.end,
            expenseDate: period.end,
            paymentStatus: 'UNPAID',
            billable: plan.billable,
            // The plan itself is what gets quoted; its entries are actuals.
            includeInQuotation: false,
            markupPercent: plan.markupPercent,
            vendor: plan.vendor,
            planId: plan.id,
            assetId: plan.assetId || null,
            createdById: plan.createdById,
          },
          client
        );
      }
      const last = periods[periods.length - 1].end;
      const ended = Boolean(plan.endDate && last >= plan.endDate);
      await ExpensePlanModel.setAccruedThrough(plan.id, last, ended, client);
      return periods.length;
    });
  }

  /** Worker entry point: accrue every active plan that has completed periods. */
  static async runPlanAccruals(asOf: string = todayIso()): Promise<{ plans: number; entries: number }> {
    const candidates = await ExpensePlanModel.findAccrualCandidates(asOf);
    let entries = 0;
    let plans = 0;
    for (const plan of candidates) {
      try {
        const n = await this.accruePlan(plan.id, asOf);
        if (n > 0) {
          plans++;
          entries += n;
        }
      } catch (err: any) {
        // One bad plan must not stop the others.
        expLogger.error('Plan accrual failed', { planId: plan.id, tenantId: plan.tenantId, error: err?.message });
      }
    }
    if (entries > 0) expLogger.info('Expense plan accrual run', { plans, entries, asOf });
    return { plans, entries };
  }

  // ── Quotations ────────────────────────────────────────────────────────

  /** Plan pricing summary for quotation lines. */
  static planQuoteLine(plan: ExpensePlan) {
    const qty = plannedQuantity(plan.billingBasis as PlanBillingBasis, plan.startDate, plan.endDate || null);
    const grossUnit = plan.unitRate * plan.units;
    const vatPortion = plan.vatRate > 0 ? (grossUnit * plan.vatRate) / (100 + plan.vatRate) : 0;
    const unit = BILLING_UNIT_LABELS[plan.billingBasis];
    const units = plan.units !== 1 ? ` x ${plan.units}` : '';
    return {
      sourceType: 'plan' as const,
      id: plan.id,
      description: `${plan.description} (${BILLING_BASIS_LABELS[plan.billingBasis].toLowerCase()}${units})`,
      quantity: qty,
      unitPrice: quoteUnitPrice(grossUnit, vatPortion, plan.markupPercent),
      detail: plan.endDate ? `${qty} ${unit}, ${plan.startDate} to ${plan.endDate}` : `from ${plan.startDate}, open-ended (1 ${unit.replace(/s$/, '')} quoted)`,
    };
  }

  /** Costs on a project flagged for quoting and not yet on a quotation. */
  static async getQuotableCosts(params: { user: any; tenantId?: string; projectId: string }) {
    if (!params.tenantId || !params.projectId) return { status: 'NOT_FOUND' as const };
    if (!(await ExpenseModel.projectBelongsToTenant(params.projectId, params.tenantId))) return { status: 'NOT_FOUND' as const };
    if (!(await canTouchRecord(params.user, params.projectId))) return { status: 'FORBIDDEN' as const };

    const { expenses, plans } = await ExpenseModel.findQuotableForProject(params.projectId, params.tenantId);
    const lines = [
      ...expenses.map((e) => {
        const qty = e.billingBasis === BillingBasis.ONE_OFF ? 1 : e.quantity || 1;
        const grossUnit = e.billingBasis === BillingBasis.ONE_OFF ? e.amount : e.unitRate || e.amount;
        const vatPortion = e.amount > 0 ? (e.vatAmount * grossUnit) / e.amount : 0;
        return {
          sourceType: 'expense' as const,
          id: e.id,
          description: e.description,
          quantity: qty,
          unitPrice: quoteUnitPrice(grossUnit, vatPortion, e.markupPercent),
          detail: `${EXPENSE_TYPE_LABELS[e.expenseType]} on ${toIsoDate(e.expenseDate)}`,
        };
      }),
      ...plans.map((p) => this.planQuoteLine(p)),
    ];
    return { status: 'OK' as const, lines };
  }

  /** Parse "expense:<id>" / "plan:<id>" refs posted with a quotation. */
  static parseCostRefs(raw: unknown): { expenseIds: string[]; planIds: string[] } {
    const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).slice(0, 200);
    const expenseIds = new Set<string>();
    const planIds = new Set<string>();
    for (const item of list) {
      const m = /^(expense|plan):([A-Za-z0-9-]{1,64})$/.exec(String(item));
      if (!m) continue;
      (m[1] === 'expense' ? expenseIds : planIds).add(m[2]);
    }
    return { expenseIds: [...expenseIds], planIds: [...planIds] };
  }
}

export default ExpenseService;
