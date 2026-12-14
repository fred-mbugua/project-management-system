// ══════════════════════════════════════════════════════════════════════
// Expense Management Service
// ══════════════════════════════════════════════════════════════════════

import { ExpenseModel } from '../models/expense.model';
import { TenantModel } from '../models/tenant.model';
import { ExpenseCategory } from '../models/types';
import { isAssignedProjectsOnly } from '../middleware/rbac';

export class ExpenseService {
  static async listExpenses(params: {
    user: any;
    tenantId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    category?: string;
    limit: number;
    offset: number;
  }) {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    const filterTenantId = params.tenantId && !isSuper ? params.tenantId : null;
    const statsTenantId = params.tenantId || null;
    const isScoped = params.user ? isAssignedProjectsOnly(params.user) : false;
    const scopedUserId = isScoped && params.user ? params.user.id : null;

    const [paginated, projects, stats] = await Promise.all([
      ExpenseModel.findPaginated({
        tenantId: filterTenantId,
        scopedUserId,
        search: params.search,
        startDate: params.startDate,
        endDate: params.endDate,
        category: params.category,
        limit: params.limit,
        offset: params.offset,
      }),
      ExpenseModel.findSelectableProjects(statsTenantId, scopedUserId),
      ExpenseModel.getStats(statsTenantId),
    ]);

    return {
      expenses: paginated.rows,
      total: paginated.total,
      projects,
      stats,
      categories: Object.values(ExpenseCategory),
    };
  }

  static async createExpense(params: {
    user: any;
    tenantId?: string;
    body: Record<string, any>;
  }): Promise<{ success: boolean; error?: string; redirectToLogin?: boolean }> {
    const isSuper = params.user?.role === 'SUPER_ADMIN';
    let tenantId = params.tenantId;
    if (!tenantId && isSuper) {
      tenantId = (await TenantModel.findFirstActiveId()) || undefined;
    }
    if (!tenantId) {
      return { success: false, redirectToLogin: true };
    }

    const { description, category, amount, vatAmount, projectId, vendor, referenceNo, billable } = params.body;
    if (!description || !amount) {
      return { success: false, error: 'Description and amount are required.' };
    }

    await ExpenseModel.create({
      tenantId,
      projectId: projectId || null,
      category: category as ExpenseCategory,
      description,
      amount: parseFloat(amount) || 0,
      vatAmount: parseFloat(vatAmount) || 0,
      vendor: vendor || null,
      referenceNo: referenceNo || null,
      billable: billable === 'on' || billable === 'true',
      expenseDate: new Date(),
    });

    return { success: true };
  }
}

export default ExpenseService;
