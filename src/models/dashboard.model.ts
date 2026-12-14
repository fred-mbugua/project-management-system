// ══════════════════════════════════════════════════════════════════════
// Dashboard Analytics Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';

export class DashboardModel {
  static async getSuperAdminOverview(client?: PoolClient): Promise<{
    totalTenants: number;
    totalUsers: number;
    activeSubscriptions: number;
    totalRevenue: number;
    recentTenants: any[];
  }> {
    const runner = client ? client.query.bind(client) : query;
    const [tenantsRes, usersRes, subscriptionsRes, paymentsRes, recentTenantsRes] = await Promise.all([
      runner(`SELECT COUNT(*)::int as count FROM tenants WHERE is_active = TRUE`),
      runner(`SELECT COUNT(*)::int as count FROM users WHERE is_active = TRUE`),
      runner(`SELECT COUNT(*)::int as count FROM tenant_subscriptions WHERE status = 'ACTIVE'`),
      runner(`SELECT COALESCE(SUM(amount), 0)::numeric as total FROM payments WHERE status = 'COMPLETED'`),
      runner(`
        SELECT t.*, ts.status as sub_status, sp.name as plan_name 
        FROM tenants t 
        LEFT JOIN tenant_subscriptions ts ON t.id = ts.tenant_id 
        LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id 
        ORDER BY t.created_at DESC 
        LIMIT 5
      `),
    ]);

    return {
      totalTenants: tenantsRes.rows[0]?.count || 0,
      totalUsers: usersRes.rows[0]?.count || 0,
      activeSubscriptions: subscriptionsRes.rows[0]?.count || 0,
      totalRevenue: parseFloat(paymentsRes.rows[0]?.total || 0),
      recentTenants: recentTenantsRes.rows,
    };
  }

  static async getTenantDashboardData(
    params: {
      tenantId: string;
      scopedUserId: string | null;
      canSeeProjects: boolean;
      canSeeInvoices: boolean;
      canSeeClients: boolean;
    },
    client?: PoolClient
  ): Promise<{
    projectCounts: { total: number; active: number; completed: number };
    clientCounts: { total: number; active: number };
    taskCounts: { total: number; pending: number; completed: number };
    financials: { total_invoiced: any; total_received: any; total_due: any };
    recentProjects: any[];
    recentInvoices: any[];
    recentTasks: any[];
  }> {
    const runner = client ? client.query.bind(client) : query;
    const { tenantId, scopedUserId, canSeeProjects, canSeeInvoices, canSeeClients } = params;

    const projectCountsQuery = !canSeeProjects
      ? Promise.resolve({ rows: [{ total: 0, active: 0, completed: 0 }] })
      : scopedUserId
      ? runner(
          `SELECT 
            COUNT(*)::int as total,
            COUNT(CASE WHEN p.status = 'IN_PROGRESS' THEN 1 END)::int as active,
            COUNT(CASE WHEN p.status = 'COMPLETED' THEN 1 END)::int as completed
           FROM projects p
           WHERE p.tenant_id = $1 AND (
             EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2)
             OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to_id = $2)
           )`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT 
            COUNT(*)::int as total,
            COUNT(CASE WHEN status = 'IN_PROGRESS' THEN 1 END)::int as active,
            COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END)::int as completed
           FROM projects WHERE tenant_id = $1`,
          [tenantId]
        );

    const clientCountsQuery = !canSeeClients
      ? Promise.resolve({ rows: [{ total: 0, active: 0 }] })
      : scopedUserId
      ? runner(
          `SELECT
            COUNT(DISTINCT c.id)::int as total,
            COUNT(DISTINCT CASE WHEN c.is_active = TRUE THEN c.id END)::int as active
           FROM clients c
           JOIN projects p ON p.client_id = c.id
           WHERE c.tenant_id = $1 AND p.tenant_id = $1 AND (
             EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2)
             OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to_id = $2)
           )`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT
            COUNT(*)::int as total,
            COUNT(CASE WHEN is_active = TRUE THEN 1 END)::int as active
           FROM clients
           WHERE tenant_id = $1`,
          [tenantId]
        );

    const taskCountsQuery = scopedUserId
      ? runner(
          `SELECT 
            COUNT(*)::int as total,
            COUNT(CASE WHEN t.status != 'COMPLETED' THEN 1 END)::int as pending,
            COUNT(CASE WHEN t.status = 'COMPLETED' THEN 1 END)::int as completed
           FROM tasks t
           WHERE t.tenant_id = $1 AND (
             t.assigned_to_id = $2
             OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = t.project_id AND pm.user_id = $2)
           )`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT 
            COUNT(*)::int as total,
            COUNT(CASE WHEN status != 'COMPLETED' THEN 1 END)::int as pending,
            COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END)::int as completed
           FROM tasks WHERE tenant_id = $1`,
          [tenantId]
        );

    const financialsQuery = !canSeeInvoices
      ? Promise.resolve({ rows: [{ total_invoiced: 0, total_received: 0, total_due: 0 }] })
      : scopedUserId
      ? runner(
          `SELECT 
            COALESCE(SUM(total_amount), 0)::numeric as total_invoiced,
            COALESCE(SUM(amount_paid), 0)::numeric as total_received,
            COALESCE(SUM(balance_due), 0)::numeric as total_due
           FROM invoices i
           WHERE i.tenant_id = $1 AND i.project_id IS NOT NULL AND (
             EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = i.project_id AND pm.user_id = $2)
             OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = i.project_id AND t.assigned_to_id = $2)
           )`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT 
            COALESCE(SUM(total_amount), 0)::numeric as total_invoiced,
            COALESCE(SUM(amount_paid), 0)::numeric as total_received,
            COALESCE(SUM(balance_due), 0)::numeric as total_due
           FROM invoices WHERE tenant_id = $1`,
          [tenantId]
        );

    const recentProjectsQuery = !canSeeProjects
      ? Promise.resolve({ rows: [] })
      : scopedUserId
      ? runner(
          `SELECT p.*, c.name as client_name,
            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) as task_count,
            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status = 'COMPLETED') as completed_task_count
           FROM projects p
           LEFT JOIN clients c ON p.client_id = c.id
           WHERE p.tenant_id = $1 AND (
             EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2)
             OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to_id = $2)
           )
           ORDER BY p.created_at DESC
           LIMIT 5`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT p.*, c.name as client_name,
            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) as task_count,
            (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status = 'COMPLETED') as completed_task_count
           FROM projects p
           LEFT JOIN clients c ON p.client_id = c.id
           WHERE p.tenant_id = $1
           ORDER BY p.created_at DESC
           LIMIT 5`,
          [tenantId]
        );

    const recentInvoicesQuery = !canSeeInvoices
      ? Promise.resolve({ rows: [] })
      : scopedUserId
      ? runner(
          `SELECT i.*, c.name as client_name
           FROM invoices i
           LEFT JOIN clients c ON i.client_id = c.id
           WHERE i.tenant_id = $1 AND i.project_id IS NOT NULL AND (
             EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = i.project_id AND pm.user_id = $2)
             OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = i.project_id AND t.assigned_to_id = $2)
           )
           ORDER BY i.created_at DESC
           LIMIT 5`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT i.*, c.name as client_name
           FROM invoices i
           LEFT JOIN clients c ON i.client_id = c.id
           WHERE i.tenant_id = $1
           ORDER BY i.created_at DESC
           LIMIT 5`,
          [tenantId]
        );

    const recentTasksQuery = scopedUserId
      ? runner(
          `SELECT t.*, p.name as project_name, u.first_name, u.last_name
           FROM tasks t
           LEFT JOIN projects p ON t.project_id = p.id
           LEFT JOIN users u ON t.assigned_to_id = u.id
           WHERE t.tenant_id = $1 AND (
             t.assigned_to_id = $2
             OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = t.project_id AND pm.user_id = $2)
           )
           ORDER BY t.created_at DESC
           LIMIT 5`,
          [tenantId, scopedUserId]
        )
      : runner(
          `SELECT t.*, p.name as project_name, u.first_name, u.last_name
           FROM tasks t
           LEFT JOIN projects p ON t.project_id = p.id
           LEFT JOIN users u ON t.assigned_to_id = u.id
           WHERE t.tenant_id = $1
           ORDER BY t.created_at DESC
           LIMIT 5`,
          [tenantId]
        );

    const [
      projectCountsRes,
      clientCountsRes,
      taskCountsRes,
      financialsRes,
      recentProjectsRes,
      recentInvoicesRes,
      recentTasksRes,
    ] = await Promise.all([
      projectCountsQuery,
      clientCountsQuery,
      taskCountsQuery,
      financialsQuery,
      recentProjectsQuery,
      recentInvoicesQuery,
      recentTasksQuery,
    ]);

    return {
      projectCounts: projectCountsRes.rows[0] || { total: 0, active: 0, completed: 0 },
      clientCounts: clientCountsRes.rows[0] || { total: 0, active: 0 },
      taskCounts: taskCountsRes.rows[0] || { total: 0, pending: 0, completed: 0 },
      financials: financialsRes.rows[0] || { total_invoiced: 0, total_received: 0, total_due: 0 },
      recentProjects: recentProjectsRes.rows,
      recentInvoices: recentInvoicesRes.rows,
      recentTasks: recentTasksRes.rows,
    };
  }
}

export default DashboardModel;
