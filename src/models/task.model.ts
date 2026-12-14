// ══════════════════════════════════════════════════════════════════════
// Task Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { Task, TaskStatus, TaskPriority } from './types';

export interface CreateTaskInput {
  id?: string;
  tenantId: string;
  projectId: string;
  assignedToId?: string | null;
  title: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  estimatedHours?: number | null;
  actualHours?: number | null;
  startDate?: Date | null;
  dueDate?: Date | null;
  progressPct?: number;
  dependsOnTaskId?: string | null;
  completedAt?: Date | null;
}

export interface UpdateTaskInput {
  assignedToId?: string | null;
  title: string;
  description?: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  estimatedHours?: number | null;
  actualHours?: number | null;
  startDate?: Date | null;
  dueDate?: Date | null;
  progressPct?: number;
  dependsOnTaskId?: string | null;
  completedAt?: Date | null;
}

export interface UpdateTaskScheduleInput {
  startDate?: Date | null;
  dueDate?: Date | null;
  progressPct?: number;
  dependsOnTaskId?: string | null;
  hasStartDate?: boolean;
  hasDueDate?: boolean;
  hasProgressPct?: boolean;
  hasDependsOn?: boolean;
}

export class TaskModel {
  private static mapRow(row: any): Task {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      projectId: row.project_id,
      assignedToId: row.assigned_to_id,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      estimatedHours: row.estimated_hours != null ? parseFloat(row.estimated_hours) : null,
      actualHours: row.actual_hours != null ? parseFloat(row.actual_hours) : null,
      startDate: row.start_date ? new Date(row.start_date) : null,
      dueDate: row.due_date ? new Date(row.due_date) : null,
      progressPct: row.progress_pct != null ? Number(row.progress_pct) : (row.status === 'COMPLETED' ? 100 : 0),
      dependsOnTaskId: row.depends_on_task_id || null,
      completedAt: row.completed_at ? new Date(row.completed_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findById(id: string, client?: PoolClient): Promise<Task | null> {
    const sql = `SELECT * FROM tasks WHERE id = $1 LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByIdAndProject(
    taskId: string,
    projectId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<Task | null> {
    const params: any[] = [taskId, projectId];
    const tenantFilter = tenantId ? (params.push(tenantId), ` AND tenant_id = $3`) : '';
    const sql = `SELECT * FROM tasks WHERE id = $1 AND project_id = $2${tenantFilter} LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByProject(projectId: string, client?: PoolClient): Promise<Task[]> {
    const sql = `SELECT * FROM tasks WHERE project_id = $1 ORDER BY created_at ASC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [projectId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreateTaskInput, client?: PoolClient): Promise<Task> {
    const status = data.status || TaskStatus.TODO;
    const progressPct =
      data.progressPct != null
        ? Math.max(0, Math.min(100, Math.round(data.progressPct)))
        : status === TaskStatus.COMPLETED
          ? 100
          : 0;
    const sql = `
      INSERT INTO tasks (
        id, tenant_id, project_id, assigned_to_id, title,
        description, status, priority, estimated_hours,
        actual_hours, start_date, due_date, progress_pct, depends_on_task_id, completed_at, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId,
      data.projectId,
      data.assignedToId || null,
      data.title.trim(),
      data.description || null,
      status,
      data.priority || TaskPriority.MEDIUM,
      data.estimatedHours ?? null,
      data.actualHours ?? null,
      data.startDate || null,
      data.dueDate || null,
      progressPct,
      data.dependsOnTaskId || null,
      data.completedAt || null,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  static async update(
    taskId: string,
    projectId: string,
    tenantId: string | null,
    data: UpdateTaskInput,
    client?: PoolClient
  ): Promise<Task | null> {
    const progressPct =
      data.status === TaskStatus.COMPLETED
        ? 100
        : data.progressPct != null
          ? Math.max(0, Math.min(100, Math.round(data.progressPct)))
          : 0;
    const values: any[] = [
      data.assignedToId || null,
      data.title.trim(),
      data.description ?? null,
      data.status,
      data.priority,
      data.estimatedHours ?? null,
      data.actualHours ?? null,
      data.startDate || null,
      data.dueDate || null,
      progressPct,
      data.dependsOnTaskId || null,
      data.completedAt ?? null,
      taskId,
      projectId,
    ];
    const tenantFilter = tenantId ? (values.push(tenantId), ` AND tenant_id = $15`) : '';
    const sql = `
      UPDATE tasks SET
        assigned_to_id = $1,
        title = $2,
        description = $3,
        status = $4,
        priority = $5,
        estimated_hours = $6,
        actual_hours = $7,
        start_date = $8,
        due_date = $9,
        progress_pct = $10,
        depends_on_task_id = $11,
        completed_at = $12,
        updated_at = NOW()
      WHERE id = $13 AND project_id = $14${tenantFilter}
      RETURNING *
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async updateStatus(
    taskId: string,
    projectId: string,
    tenantId: string | null,
    status: TaskStatus,
    client?: PoolClient
  ): Promise<Task | null> {
    const values: any[] = [status, taskId, projectId];
    const tenantFilter = tenantId ? (values.push(tenantId), ` AND tenant_id = $4`) : '';
    const sql = `
      UPDATE tasks SET
        status = $1::task_status,
        progress_pct = CASE
          WHEN $1::task_status = 'COMPLETED' THEN 100
          WHEN $1::task_status = 'TODO' AND progress_pct = 100 THEN 0
          ELSE progress_pct
        END,
        completed_at = CASE WHEN $1::task_status = 'COMPLETED' THEN COALESCE(completed_at, NOW()) ELSE NULL END,
        updated_at = NOW()
      WHERE id = $2 AND project_id = $3${tenantFilter}
      RETURNING *
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async updateSchedule(
    taskId: string,
    projectId: string,
    tenantId: string | null,
    data: UpdateTaskScheduleInput,
    client?: PoolClient
  ): Promise<Task | null> {
    const sets: string[] = [];
    const values: any[] = [];

    if (data.hasStartDate) {
      values.push(data.startDate || null);
      sets.push(`start_date = $${values.length}`);
    }
    if (data.hasDueDate) {
      values.push(data.dueDate || null);
      sets.push(`due_date = $${values.length}`);
    }
    if (data.hasProgressPct && data.progressPct != null) {
      const clamped = Math.max(0, Math.min(100, Math.round(data.progressPct)));
      values.push(clamped);
      sets.push(`progress_pct = $${values.length}`);
    }
    if (data.hasDependsOn) {
      values.push(data.dependsOnTaskId || null);
      sets.push(`depends_on_task_id = $${values.length}`);
    }

    if (sets.length === 0) {
      return this.findByIdAndProject(taskId, projectId, tenantId, client);
    }

    sets.push('updated_at = NOW()');
    values.push(taskId);
    const idParam = values.length;
    values.push(projectId);
    const projParam = values.length;
    let tenantFilter = '';
    if (tenantId) {
      values.push(tenantId);
      tenantFilter = ` AND tenant_id = $${values.length}`;
    }

    const sql = `
      UPDATE tasks SET ${sets.join(', ')}
      WHERE id = $${idParam} AND project_id = $${projParam}${tenantFilter}
      RETURNING *
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async createMany(tasks: CreateTaskInput[], client?: PoolClient): Promise<Task[]> {
    const results: Task[] = [];
    for (const t of tasks) {
      const created = await this.create(t, client);
      results.push(created);
    }
    return results;
  }

  static async findRawByIdAndProject(
    taskId: string,
    projectId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const sql = tenantId
      ? `SELECT * FROM tasks WHERE id = $1 AND project_id = $2 AND tenant_id = $3 LIMIT 1`
      : `SELECT * FROM tasks WHERE id = $1 AND project_id = $2 LIMIT 1`;
    const params = tenantId ? [taskId, projectId, tenantId] : [taskId, projectId];
    const res = await runner(sql, params);
    return res.rows[0] || null;
  }

  static async deleteById(taskId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`DELETE FROM tasks WHERE id = $1`, [taskId]);
  }
}
