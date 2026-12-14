// ══════════════════════════════════════════════════════════════════════
// Dashboard Analytics Service
// ══════════════════════════════════════════════════════════════════════

import { DashboardModel } from '../models/dashboard.model';
import { formatKES } from '../utils/taxCalculator';
import { isAssignedProjectsOnly, hasModulePermission } from '../middleware/rbac';

export class DashboardService {
  static async getSuperAdminDashboard() {
    const overview = await DashboardModel.getSuperAdminOverview();
    return {
      stats: {
        totalTenants: overview.totalTenants,
        totalUsers: overview.totalUsers,
        activeSubscriptions: overview.activeSubscriptions,
        totalRevenue: overview.totalRevenue,
        formattedRevenue: formatKES(overview.totalRevenue),
      },
      recentTenants: overview.recentTenants,
    };
  }

  static async getTenantDashboard(user: any, tenantId: string) {
    const isScoped = isAssignedProjectsOnly(user);
    const canSeeProjects = hasModulePermission(user, 'projects', 'view');
    const canSeeInvoices = hasModulePermission(user, 'invoices', 'view');
    const canSeeClients = hasModulePermission(user, 'clients', 'view');

    const data = await DashboardModel.getTenantDashboardData({
      tenantId,
      scopedUserId: isScoped ? user.id : null,
      canSeeProjects,
      canSeeInvoices,
      canSeeClients,
    });

    const totalInvoiced = parseFloat(data.financials.total_invoiced);
    const totalReceived = parseFloat(data.financials.total_received);
    const totalDue = parseFloat(data.financials.total_due);

    return {
      stats: {
        totalProjects: data.projectCounts.total,
        activeProjects: data.projectCounts.active,
        completedProjects: data.projectCounts.completed,
        totalClients: data.clientCounts.total,
        activeClients: data.clientCounts.active,
        totalTasks: data.taskCounts.total,
        pendingTasks: data.taskCounts.pending,
        completedTasks: data.taskCounts.completed,
        totalInvoiced,
        totalReceived,
        totalDue,
        formattedReceived: formatKES(totalReceived),
        formattedDue: formatKES(totalDue),
      },
      recentProjects: data.recentProjects,
      recentInvoices: data.recentInvoices,
      recentTasks: data.recentTasks,
    };
  }
}

export default DashboardService;
