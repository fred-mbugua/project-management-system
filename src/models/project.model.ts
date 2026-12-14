// ══════════════════════════════════════════════════════════════════════
// Project Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { Project, ProjectStatus } from './types';

export interface CreateProjectInput {
  id?: string;
  tenantId: string;
  clientId?: string | null;
  name: string;
  code: string;
  description?: string | null;
  status?: ProjectStatus;
  budget?: number | null;
  startDate?: Date | null;
  endDate?: Date | null;
}

export interface UpdateProjectInput {
  clientId?: string | null;
  name: string;
  code: string;
  description?: string | null;
  status: ProjectStatus;
  budget?: number | null;
  startDate?: Date | null;
  endDate?: Date | null;
  completedAt?: Date | null;
}

export class ProjectModel {
  private static mapRow(row: any): Project {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      clientId: row.client_id,
      name: row.name,
      code: row.code,
      description: row.description,
      status: row.status,
      budget: row.budget != null ? parseFloat(row.budget) : null,
      startDate: row.start_date ? new Date(row.start_date) : null,
      endDate: row.end_date ? new Date(row.end_date) : null,
      completedAt: row.completed_at ? new Date(row.completed_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findById(id: string, client?: PoolClient): Promise<Project | null> {
    const sql = `SELECT * FROM projects WHERE id = $1 LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByIdAndTenant(
    id: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<Project | null> {
    const params: any[] = [id];
    const tenantFilter = tenantId ? (params.push(tenantId), ` AND tenant_id = $2`) : '';
    const sql = `SELECT * FROM projects WHERE id = $1${tenantFilter} LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenantAndCode(
    tenantId: string,
    code: string,
    client?: PoolClient
  ): Promise<Project | null> {
    const sql = `
      SELECT * FROM projects
      WHERE tenant_id = $1 AND code = $2
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId, code]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenantAndCodeExcludingId(
    tenantId: string,
    code: string,
    excludeId: string,
    client?: PoolClient
  ): Promise<Project | null> {
    const sql = `
      SELECT * FROM projects
      WHERE tenant_id = $1 AND code = $2 AND id != $3
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId, code, excludeId]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenant(tenantId: string, client?: PoolClient): Promise<Project[]> {
    const sql = `
      SELECT * FROM projects
      WHERE tenant_id = $1
      ORDER BY created_at DESC
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreateProjectInput, client?: PoolClient): Promise<Project> {
    const sql = `
      INSERT INTO projects (
        id, tenant_id, client_id, name, code,
        description, status, budget, start_date, end_date, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId,
      data.clientId || null,
      data.name.trim(),
      data.code.trim(),
      data.description || null,
      data.status || ProjectStatus.PLANNING,
      data.budget ?? null,
      data.startDate || null,
      data.endDate || null,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  static async update(
    id: string,
    tenantId: string | null,
    data: UpdateProjectInput,
    client?: PoolClient
  ): Promise<Project | null> {
    const values: any[] = [
      data.clientId || null,
      data.name.trim(),
      data.code.trim(),
      data.description ?? null,
      data.status,
      data.budget ?? null,
      data.startDate || null,
      data.endDate || null,
      data.completedAt ?? null,
      id,
    ];
    const tenantFilter = tenantId ? (values.push(tenantId), ` AND tenant_id = $11`) : '';
    const sql = `
      UPDATE projects SET
        client_id = $1,
        name = $2,
        code = $3,
        description = $4,
        status = $5,
        budget = $6,
        start_date = $7,
        end_date = $8,
        completed_at = $9,
        updated_at = NOW()
      WHERE id = $10${tenantFilter}
      RETURNING *
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async upsert(data: CreateProjectInput, client?: PoolClient): Promise<Project> {
    const existing = await this.findByTenantAndCode(data.tenantId, data.code, client);
    if (existing) return existing;
    return await this.create(data, client);
  }

  static async getDocumentStorageStats(
    tenantId: string,
    client?: PoolClient
  ): Promise<{ totalBytes: number; count: number }> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COALESCE(SUM(file_size), 0)::bigint as total_bytes, COUNT(*)::int as count 
       FROM project_documents WHERE tenant_id = $1`,
      [tenantId]
    );
    return {
      totalBytes: parseInt(res.rows[0]?.total_bytes || '0', 10),
      count: parseInt(res.rows[0]?.count || '0', 10),
    };
  }

  static async existsForTenant(
    projectId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<boolean> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id FROM projects WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [projectId, tenantId]
    );
    return (res.rowCount || 0) > 0;
  }

  static async isUserAssignedToProject(
    projectId: string,
    userId: string,
    client?: PoolClient
  ): Promise<boolean> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2
       UNION
       SELECT 1 FROM tasks WHERE project_id = $1 AND assigned_to_id = $2
       LIMIT 1`,
      [projectId, userId]
    );
    return (res.rowCount || 0) > 0 || res.rows.length > 0;
  }

  static async findActiveForSelect(
    tenantId: string | null,
    scopedUserId: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    if (scopedUserId && tenantId) {
      const res = await runner(
        `SELECT id, name, code FROM projects WHERE tenant_id = $1 AND status != 'CANCELLED' AND (
          EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id AND pm.user_id = $2)
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = projects.id AND t.assigned_to_id = $2)
        ) ORDER BY name ASC`,
        [tenantId, scopedUserId]
      );
      return res.rows;
    }
    if (tenantId) {
      const res = await runner(
        `SELECT id, name, code FROM projects WHERE tenant_id = $1 AND status != 'CANCELLED' ORDER BY name ASC`,
        [tenantId]
      );
      return res.rows;
    }
    const res = await runner(
      `SELECT id, name, code FROM projects WHERE status != 'CANCELLED' ORDER BY name ASC`
    );
    return res.rows;
  }

  static async findForEditSelect(
    tenantId: string,
    currentProjectId: string | null,
    scopedUserId: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    if (scopedUserId) {
      const res = await runner(
        `SELECT id, name, code, status FROM projects
         WHERE tenant_id = $1 AND (status != 'CANCELLED' OR id = $2) AND (
           EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id AND pm.user_id = $3)
           OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = projects.id AND t.assigned_to_id = $3)
         )
         ORDER BY name ASC`,
        [tenantId, currentProjectId, scopedUserId]
      );
      return res.rows;
    }
    const res = await runner(
      `SELECT id, name, code, status FROM projects
       WHERE tenant_id = $1 AND (status != 'CANCELLED' OR id = $2)
       ORDER BY name ASC`,
      [tenantId, currentProjectId]
    );
    return res.rows;
  }

  static async findAllForTenantSelect(tenantId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, name, code FROM projects WHERE tenant_id = $1 ORDER BY name ASC`,
      [tenantId]
    );
    return res.rows;
  }

  static async findDetailById(
    projectId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const params: any[] = [projectId];
    const tenantFilter = tenantId ? (params.push(tenantId), ` AND p.tenant_id = $2`) : '';
    const res = await runner(
      `SELECT p.*, c.name as client_name, c.email as client_email, c.phone as client_phone
       FROM projects p
       LEFT JOIN clients c ON p.client_id = c.id
       WHERE p.id = $1${tenantFilter}
       LIMIT 1`,
      params
    );
    return res.rows[0] || null;
  }

  static async findPaginatedWithCounts(
    params: {
      tenantId: string | null;
      scopedUserId: string | null;
      search?: string;
      startDate?: string;
      endDate?: string;
      status?: string;
      limit: number;
      offset: number;
    },
    client?: PoolClient
  ): Promise<{ rows: any[]; total: number }> {
    const runner = client ? client.query.bind(client) : query;
    const conditions: string[] = [];
    const values: any[] = [];
    let paramIdx = 1;

    if (params.tenantId) {
      conditions.push(`p.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.scopedUserId) {
      conditions.push(`(
        EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $${paramIdx})
        OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assigned_to_id = $${paramIdx})
      )`);
      values.push(params.scopedUserId);
      paramIdx++;
    }
    if (params.search) {
      conditions.push(`(
        p.name ILIKE $${paramIdx} OR
        p.code ILIKE $${paramIdx} OR
        c.name ILIKE $${paramIdx} OR
        p.description ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`p.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`p.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }
    if (params.status) {
      conditions.push(`p.status = $${paramIdx++}`);
      values.push(params.status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(
      `SELECT COUNT(*)::int as total
       FROM projects p
       LEFT JOIN clients c ON p.client_id = c.id
       ${whereClause}`,
      values
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT 
        p.*,
        c.name as client_name,
        (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id) as task_count,
        (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.status = 'COMPLETED') as completed_task_count,
        (SELECT COUNT(*)::int FROM project_members pm WHERE pm.project_id = p.id) as member_count
       FROM projects p
       LEFT JOIN clients c ON p.client_id = c.id
       ${whereClause}
       ORDER BY p.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  static async findProjectShowBundle(
    projectId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<{
    tasks: any[];
    members: any[];
    users: any[];
    documents: any[];
    invoices: any[];
    quotations: any[];
    expenses: any[];
  }> {
    const runner = client ? client.query.bind(client) : query;
    const [tasksRes, membersRes, usersRes, docsRes, invoicesRes, quotationsRes, expensesRes] =
      await Promise.all([
        runner(
          `SELECT t.*, u.first_name, u.last_name, u.avatar_url
           FROM tasks t
           LEFT JOIN users u ON t.assigned_to_id = u.id
           WHERE t.project_id = $1 AND t.tenant_id = $2
           ORDER BY CASE WHEN t.status = 'COMPLETED' THEN 1 ELSE 0 END ASC, t.created_at DESC`,
          [projectId, tenantId]
        ),
        runner(
          `SELECT pm.*, u.first_name, u.last_name, u.email, u.phone, u.role as user_global_role
           FROM project_members pm
           JOIN users u ON pm.user_id = u.id
           WHERE pm.project_id = $1
           ORDER BY pm.joined_at ASC`,
          [projectId]
        ),
        runner(
          `SELECT id, first_name, last_name, email, role FROM users WHERE tenant_id = $1 AND is_active = TRUE ORDER BY first_name ASC`,
          [tenantId]
        ),
        runner(
          `SELECT pd.*, u.first_name, u.last_name
           FROM project_documents pd
           LEFT JOIN users u ON pd.uploaded_by_id = u.id
           WHERE pd.project_id = $1 AND pd.tenant_id = $2
           ORDER BY pd.created_at DESC`,
          [projectId, tenantId]
        ),
        runner(
          `SELECT i.*, c.name as client_name
           FROM invoices i
           LEFT JOIN clients c ON i.client_id = c.id
           WHERE i.project_id = $1 AND i.tenant_id = $2
           ORDER BY i.created_at DESC`,
          [projectId, tenantId]
        ),
        runner(
          `SELECT q.*, c.name as client_name
           FROM quotations q
           LEFT JOIN clients c ON q.client_id = c.id
           WHERE q.project_id = $1 AND q.tenant_id = $2
           ORDER BY q.created_at DESC`,
          [projectId, tenantId]
        ),
        runner(
          `SELECT e.*
           FROM expenses e
           WHERE e.project_id = $1 AND e.tenant_id = $2
           ORDER BY e.expense_date DESC
           LIMIT 20`,
          [projectId, tenantId]
        ),
      ]);

    return {
      tasks: tasksRes.rows,
      members: membersRes.rows,
      users: usersRes.rows,
      documents: docsRes.rows,
      invoices: invoicesRes.rows,
      quotations: quotationsRes.rows,
      expenses: expensesRes.rows,
    };
  }

  static async createDocument(
    data: {
      tenantId: string;
      projectId: string;
      name: string;
      fileUrl: string;
      fileSize: number;
      fileType: string;
      uploadedById: string | null;
    },
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `INSERT INTO project_documents (
        id, tenant_id, project_id, name, file_url, file_size, file_type, uploaded_by_id, created_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, NOW()
      )`,
      [
        data.tenantId,
        data.projectId,
        data.name,
        data.fileUrl,
        data.fileSize,
        data.fileType,
        data.uploadedById,
      ]
    );
  }

  static async findDocumentById(
    docId: string,
    projectId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT pd.*, u.first_name, u.last_name
       FROM project_documents pd
       LEFT JOIN users u ON pd.uploaded_by_id = u.id
       WHERE pd.id = $1 AND pd.project_id = $2 AND pd.tenant_id = $3
       LIMIT 1`,
      [docId, projectId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async deleteDocumentById(docId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`DELETE FROM project_documents WHERE id = $1`, [docId]);
  }

  static async findRawByIdAndTenant(
    projectId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const sql = tenantId
      ? `SELECT * FROM projects WHERE id = $1 AND tenant_id = $2 LIMIT 1`
      : `SELECT * FROM projects WHERE id = $1 LIMIT 1`;
    const params = tenantId ? [projectId, tenantId] : [projectId];
    const res = await runner(sql, params);
    return res.rows[0] || null;
  }

  static async upsertMember(
    data: {
      projectId: string;
      userId: string;
      roleInProject: string;
      rateType: string;
      rate: number | null;
    },
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `INSERT INTO project_members (
        id, project_id, user_id, role_in_project, rate_type, rate, joined_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5, NOW()
      )
      ON CONFLICT (project_id, user_id) 
      DO UPDATE SET 
        role_in_project = EXCLUDED.role_in_project,
        rate_type = EXCLUDED.rate_type,
        rate = EXCLUDED.rate`,
      [data.projectId, data.userId, data.roleInProject, data.rateType, data.rate]
    );
  }

  static async removeMember(projectId: string, userId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, [projectId, userId]);
  }

  static async getDeletionSummary(
    projectId: string,
    client?: PoolClient
  ): Promise<{ taskCount: number; documentCount: number; memberCount: number; documentUrls: string[] }> {
    const runner = client ? client.query.bind(client) : query;
    const [taskCountRes, docCountRes, memberCountRes, docsRes] = await Promise.all([
      runner(`SELECT COUNT(*)::int as count FROM tasks WHERE project_id = $1`, [projectId]),
      runner(`SELECT COUNT(*)::int as count FROM project_documents WHERE project_id = $1`, [projectId]),
      runner(`SELECT COUNT(*)::int as count FROM project_members WHERE project_id = $1`, [projectId]),
      runner(`SELECT file_url FROM project_documents WHERE project_id = $1`, [projectId]),
    ]);
    return {
      taskCount: taskCountRes.rows[0]?.count || 0,
      documentCount: docCountRes.rows[0]?.count || 0,
      memberCount: memberCountRes.rows[0]?.count || 0,
      documentUrls: docsRes.rows.map((r: any) => r.file_url).filter(Boolean),
    };
  }

  static async deleteProjectCascade(projectId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`DELETE FROM project_documents WHERE project_id = $1`, [projectId]);
    await runner(`DELETE FROM project_members WHERE project_id = $1`, [projectId]);
    await runner(`DELETE FROM tasks WHERE project_id = $1`, [projectId]);
    await runner(`UPDATE quotations SET project_id = NULL WHERE project_id = $1`, [projectId]);
    await runner(`UPDATE invoices SET project_id = NULL WHERE project_id = $1`, [projectId]);
    await runner(`UPDATE expenses SET project_id = NULL WHERE project_id = $1`, [projectId]);
    await runner(`UPDATE maintenance_schedules SET project_id = NULL WHERE project_id = $1`, [projectId]);
    await runner(`DELETE FROM projects WHERE id = $1`, [projectId]);
  }
}
