// ══════════════════════════════════════════════════════════════════════
// Asset Model - Raw PostgreSQL Queries
// assets: equipment used on projects; asset_assignments: custody history.
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import { toIsoDate } from './expense.model';
import type { AssetCondition, AssetInput, AssetStatus } from '../utils/assetForm';

type Runner = (text: string, params?: any[]) => Promise<any>;
const runnerFor = (client?: PoolClient): Runner => (client ? client.query.bind(client) : query);

export interface Asset {
  id: string;
  tenantId: string;
  name: string;
  assetTag: string | null;
  serialNumber: string | null;
  modelName: string | null;
  manufacturer: string | null;
  category: string | null;
  description: string | null;
  labels: string[];
  ownership: 'TENANT' | 'CLIENT';
  clientId: string | null;
  pendingClientName: string | null;
  pendingClientEmail: string | null;
  pendingClientPhone: string | null;
  pendingClientKraPin: string | null;
  receivedFrom: string | null;
  receivedDate: string | null;
  receivedCondition: AssetCondition | null;
  receivedNotes: string | null;
  expectedReturnDate: string | null;
  returnedDate: string | null;
  returnedTo: string | null;
  returnedCondition: AssetCondition | null;
  returnedNotes: string | null;
  purchaseDate: string | null;
  purchaseCost: number | null;
  supplier: string | null;
  status: AssetStatus;
  projectId: string | null;
  assignedUserId: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
  // Joined display fields (present on list/detail queries)
  projectName?: string | null;
  projectCode?: string | null;
  clientName?: string | null;
  assignedUserName?: string | null;
}

export interface AssetAssignment {
  id: string;
  assetId: string;
  projectId: string | null;
  userId: string | null;
  assignedFrom: string;
  assignedTo: string | null;
  conditionOut: AssetCondition | null;
  conditionIn: AssetCondition | null;
  notes: string | null;
  projectName?: string | null;
  projectCode?: string | null;
  userName?: string | null;
}

export interface AssetListFilters {
  tenantId: string;
  scopedUserId?: string | null;
  search?: string;
  ownership?: string;
  status?: string;
  projectId?: string;
  clientId?: string;
  label?: string;
}

const DETAIL_SELECT = `
  SELECT a.*, p.name AS project_name, p.code AS project_code,
         c.name AS client_name,
         NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), '') AS assigned_user_name
  FROM assets a
  LEFT JOIN projects p ON p.id = a.project_id
  LEFT JOIN clients c ON c.id = a.client_id
  LEFT JOIN users u ON u.id = a.assigned_user_id`;

export class AssetModel {
  static mapRow(row: any): Asset {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      assetTag: row.asset_tag,
      serialNumber: row.serial_number,
      modelName: row.model_name,
      manufacturer: row.manufacturer,
      category: row.category,
      description: row.description,
      labels: row.labels || [],
      ownership: row.ownership,
      clientId: row.client_id,
      pendingClientName: row.pending_client_name,
      pendingClientEmail: row.pending_client_email,
      pendingClientPhone: row.pending_client_phone,
      pendingClientKraPin: row.pending_client_kra_pin,
      receivedFrom: row.received_from,
      receivedDate: toIsoDate(row.received_date),
      receivedCondition: row.received_condition,
      receivedNotes: row.received_notes,
      expectedReturnDate: toIsoDate(row.expected_return_date),
      returnedDate: toIsoDate(row.returned_date),
      returnedTo: row.returned_to,
      returnedCondition: row.returned_condition,
      returnedNotes: row.returned_notes,
      purchaseDate: toIsoDate(row.purchase_date),
      purchaseCost: row.purchase_cost === null || row.purchase_cost === undefined ? null : parseFloat(row.purchase_cost),
      supplier: row.supplier,
      status: row.status,
      projectId: row.project_id,
      assignedUserId: row.assigned_user_id,
      createdById: row.created_by_id,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      projectName: row.project_name,
      projectCode: row.project_code,
      clientName: row.client_name,
      assignedUserName: row.assigned_user_name,
    };
  }

  private static buildWhere(f: AssetListFilters): { where: string; values: any[] } {
    const conditions = ['a.tenant_id = $1'];
    const values: any[] = [f.tenantId];
    const add = (sql: (i: number) => string, value: any) => {
      values.push(value);
      conditions.push(sql(values.length));
    };
    if (f.scopedUserId) {
      add(
        (i) => `a.project_id IS NOT NULL AND (
          EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = a.project_id AND pm.user_id = $${i})
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = a.project_id AND t.assigned_to_id = $${i}))`,
        f.scopedUserId
      );
    }
    if (f.search) {
      add(
        (i) => `(a.name ILIKE $${i} OR a.asset_tag ILIKE $${i} OR a.serial_number ILIKE $${i}
                OR a.model_name ILIKE $${i} OR a.manufacturer ILIKE $${i} OR a.category ILIKE $${i}
                OR c.name ILIKE $${i} OR a.pending_client_name ILIKE $${i} OR p.name ILIKE $${i} OR p.code ILIKE $${i})`,
        `%${f.search.replace(/[\\%_]/g, (m) => '\\' + m)}%`
      );
    }
    if (f.ownership === 'TENANT' || f.ownership === 'CLIENT') add((i) => `a.ownership = $${i}`, f.ownership);
    if (f.status) add((i) => `a.status = $${i}`, f.status);
    if (f.projectId) add((i) => `a.project_id = $${i}`, f.projectId);
    if (f.clientId) add((i) => `a.client_id = $${i}`, f.clientId);
    if (f.label) add((i) => `EXISTS (SELECT 1 FROM unnest(a.labels) l WHERE lower(l) = lower($${i}))`, f.label);
    return { where: `WHERE ${conditions.join(' AND ')}`, values };
  }

  static async findPaginated(f: AssetListFilters & { limit: number; offset: number }, client?: PoolClient): Promise<{ rows: Asset[]; total: number }> {
    const runner = runnerFor(client);
    const { where, values } = this.buildWhere(f);
    const from = `FROM assets a
      LEFT JOIN projects p ON p.id = a.project_id
      LEFT JOIN clients c ON c.id = a.client_id
      LEFT JOIN users u ON u.id = a.assigned_user_id`;
    const countRes = await runner(`SELECT COUNT(*)::int AS total ${from} ${where}`, values);
    const dataRes = await runner(
      `SELECT a.*, p.name AS project_name, p.code AS project_code, c.name AS client_name,
              NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), '') AS assigned_user_name
       ${from} ${where}
       ORDER BY a.updated_at DESC, a.name ASC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, f.limit, f.offset]
    );
    return { rows: dataRes.rows.map((r: any) => this.mapRow(r)), total: countRes.rows[0]?.total || 0 };
  }

  /** All matching rows for export (capped). */
  static async findForExport(f: AssetListFilters, cap = 10000, client?: PoolClient): Promise<Asset[]> {
    const { rows } = await this.findPaginated({ ...f, limit: cap, offset: 0 }, client);
    return rows;
  }

  static async findByIdForTenant(id: string, tenantId: string, client?: PoolClient): Promise<Asset | null> {
    const res = await runnerFor(client)(`${DETAIL_SELECT} WHERE a.id = $1 AND a.tenant_id = $2 LIMIT 1`, [id, tenantId]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async getStats(tenantId: string, scopedUserId: string | null, client?: PoolClient): Promise<any> {
    const { where, values } = this.buildWhere({ tenantId, scopedUserId });
    const res = await runnerFor(client)(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE a.status = 'ASSIGNED')::int AS in_use,
              COUNT(*) FILTER (WHERE a.ownership = 'CLIENT' AND a.status <> 'RETURNED_TO_CLIENT')::int AS client_held,
              COUNT(*) FILTER (WHERE a.ownership = 'CLIENT' AND a.client_id IS NULL)::int AS client_unlinked
       FROM assets a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN clients c ON c.id = a.client_id ${where}`,
      values
    );
    return res.rows[0];
  }

  /** Highest number used in tags like PREFIX0042, for generating the next tag. */
  static async maxTagNumber(tenantId: string, prefix: string, client?: PoolClient): Promise<number> {
    const res = await runnerFor(client)(
      `SELECT COALESCE(MAX((substring(asset_tag FROM length($2) + 1))::bigint), 0)::bigint AS n
       FROM assets WHERE tenant_id = $1 AND asset_tag ~ ('^' || $3 || '[0-9]{1,15}$')`,
      [tenantId, prefix, prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')]
    );
    return Number(res.rows[0]?.n || 0);
  }

  /** Id of another asset in the tenant already using this tag or serial (case-insensitive). */
  static async findDuplicate(
    tenantId: string,
    field: 'asset_tag' | 'serial_number',
    value: string,
    excludeId: string | null,
    client?: PoolClient
  ): Promise<{ id: string; name: string } | null> {
    const res = await runnerFor(client)(
      `SELECT id, name FROM assets
       WHERE tenant_id = $1 AND lower(btrim(${field})) = lower(btrim($2)) AND ($3::varchar IS NULL OR id <> $3)
       LIMIT 1`,
      [tenantId, value, excludeId]
    );
    return res.rows[0] || null;
  }

  static async create(tenantId: string, createdById: string | null, d: AssetInput & { assetTag: string | null; status: AssetStatus }, client?: PoolClient): Promise<Asset> {
    const res = await runnerFor(client)(
      `INSERT INTO assets (
         tenant_id, name, asset_tag, serial_number, model_name, manufacturer, category, description, labels,
         ownership, client_id, pending_client_name, pending_client_email, pending_client_phone, pending_client_kra_pin,
         received_from, received_date, received_condition, received_notes, expected_return_date,
         purchase_date, purchase_cost, supplier, status, created_by_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text[], $10, $11, $12, $13, $14, $15, $16, $17::date, $18, $19, $20::date,
                 $21::date, $22, $23, $24, $25)
       RETURNING id`,
      [
        tenantId, d.name, d.assetTag, d.serialNumber, d.modelName, d.manufacturer, d.category, d.description, d.labels,
        d.ownership, d.clientId, d.pendingClientName, d.pendingClientEmail, d.pendingClientPhone, d.pendingClientKraPin,
        d.receivedFrom, d.receivedDate, d.receivedCondition, d.receivedNotes, d.expectedReturnDate,
        d.purchaseDate, d.purchaseCost, d.supplier, d.status, createdById,
      ]
    );
    return (await this.findByIdForTenant(res.rows[0].id, tenantId, client)) as Asset;
  }

  static async update(id: string, tenantId: string, d: AssetInput & { status: AssetStatus }, client?: PoolClient): Promise<Asset | null> {
    const res = await runnerFor(client)(
      `UPDATE assets SET
         name = $3, asset_tag = $4, serial_number = $5, model_name = $6, manufacturer = $7, category = $8,
         description = $9, labels = $10::text[], ownership = $11, client_id = $12, pending_client_name = $13,
         pending_client_email = $14, pending_client_phone = $15, pending_client_kra_pin = $16,
         received_from = $17, received_date = $18::date, received_condition = $19, received_notes = $20,
         expected_return_date = $21::date, purchase_date = $22::date, purchase_cost = $23, supplier = $24,
         status = $25, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING id`,
      [
        id, tenantId, d.name, d.assetTag, d.serialNumber, d.modelName, d.manufacturer, d.category,
        d.description, d.labels, d.ownership, d.clientId, d.pendingClientName,
        d.pendingClientEmail, d.pendingClientPhone, d.pendingClientKraPin,
        d.receivedFrom, d.receivedDate, d.receivedCondition, d.receivedNotes,
        d.expectedReturnDate, d.purchaseDate, d.purchaseCost, d.supplier, d.status,
      ]
    );
    return res.rows[0] ? this.findByIdForTenant(id, tenantId, client) : null;
  }

  static async delete(id: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(`DELETE FROM assets WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return (res.rowCount || 0) > 0;
  }

  // ── Custody ────────────────────────────────────────────────────────

  static async listAssignments(assetId: string, tenantId: string, client?: PoolClient): Promise<AssetAssignment[]> {
    const res = await runnerFor(client)(
      `SELECT aa.*, p.name AS project_name, p.code AS project_code,
              NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), '') AS user_name
       FROM asset_assignments aa
       LEFT JOIN projects p ON p.id = aa.project_id
       LEFT JOIN users u ON u.id = aa.user_id
       WHERE aa.asset_id = $1 AND aa.tenant_id = $2
       ORDER BY aa.assigned_from DESC, aa.created_at DESC`,
      [assetId, tenantId]
    );
    return res.rows.map((r: any) => ({
      id: r.id,
      assetId: r.asset_id,
      projectId: r.project_id,
      userId: r.user_id,
      assignedFrom: toIsoDate(r.assigned_from) as string,
      assignedTo: toIsoDate(r.assigned_to),
      conditionOut: r.condition_out,
      conditionIn: r.condition_in,
      notes: r.notes,
      projectName: r.project_name,
      projectCode: r.project_code,
      userName: r.user_name,
    }));
  }

  /**
   * Hand the asset to a project and/or person from a date. Any open assignment is
   * closed the same day, so the history has no gaps or overlaps.
   */
  static async assign(params: {
    assetId: string;
    tenantId: string;
    projectId: string | null;
    userId: string | null;
    from: string;
    conditionOut: AssetCondition | null;
    notes: string | null;
    createdById: string | null;
  }, outer?: PoolClient): Promise<void> {
    const run = async (client: PoolClient) => {
      await client.query(`SELECT id FROM assets WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [params.assetId, params.tenantId]);
      await client.query(
        `UPDATE asset_assignments SET assigned_to = GREATEST($3::date, assigned_from)
         WHERE asset_id = $1 AND tenant_id = $2 AND assigned_to IS NULL`,
        [params.assetId, params.tenantId, params.from]
      );
      await client.query(
        `INSERT INTO asset_assignments (tenant_id, asset_id, project_id, user_id, assigned_from, condition_out, notes, created_by_id)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8)`,
        [params.tenantId, params.assetId, params.projectId, params.userId, params.from, params.conditionOut, params.notes, params.createdById]
      );
      await client.query(
        `UPDATE assets SET project_id = $3, assigned_user_id = $4, status = 'ASSIGNED', updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2`,
        [params.assetId, params.tenantId, params.projectId, params.userId]
      );
    };
    if (outer) await run(outer);
    else await withTransaction(run);
  }

  /**
   * Close the open assignment. finalStatus AVAILABLE brings it back to the store;
   * RETURNED_TO_CLIENT records the hand-back of a client's equipment.
   */
  static async release(params: {
    assetId: string;
    tenantId: string;
    on: string;
    conditionIn: AssetCondition | null;
    finalStatus: AssetStatus;
    returnedTo?: string | null;
    returnedNotes?: string | null;
  }): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(`SELECT id FROM assets WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [params.assetId, params.tenantId]);
      await client.query(
        `UPDATE asset_assignments SET assigned_to = GREATEST($3::date, assigned_from), condition_in = $4
         WHERE asset_id = $1 AND tenant_id = $2 AND assigned_to IS NULL`,
        [params.assetId, params.tenantId, params.on, params.conditionIn]
      );
      const returning = params.finalStatus === 'RETURNED_TO_CLIENT';
      await client.query(
        `UPDATE assets SET status = $3, assigned_user_id = NULL,
           project_id = CASE WHEN $4 THEN project_id ELSE NULL END,
           returned_date = CASE WHEN $4 THEN $5::date ELSE returned_date END,
           returned_to = CASE WHEN $4 THEN $6 ELSE returned_to END,
           returned_condition = CASE WHEN $4 THEN $7 ELSE returned_condition END,
           returned_notes = CASE WHEN $4 THEN $8 ELSE returned_notes END,
           updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2`,
        [params.assetId, params.tenantId, params.finalStatus, returning, params.on, params.returnedTo || null, params.conditionIn, params.returnedNotes || null]
      );
    });
  }

  /** Run several writes atomically (used by bulk import). */
  static async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTransaction(fn);
  }

  /** Existing assets whose tag or serial is in the given lists (case-insensitive). */
  static async findByTagsOrSerials(
    tenantId: string,
    tags: string[],
    serials: string[],
    client?: PoolClient
  ): Promise<Array<{ id: string; name: string; assetTag: string | null; serialNumber: string | null; status: AssetStatus }>> {
    if (!tags.length && !serials.length) return [];
    const res = await runnerFor(client)(
      `SELECT id, name, asset_tag, serial_number, status FROM assets
       WHERE tenant_id = $1 AND (
         lower(btrim(asset_tag)) = ANY($2::text[]) OR lower(btrim(serial_number)) = ANY($3::text[]))`,
      [tenantId, tags.map((t) => t.trim().toLowerCase()), serials.map((t) => t.trim().toLowerCase())]
    );
    return res.rows.map((r: any) => ({ id: r.id, name: r.name, assetTag: r.asset_tag, serialNumber: r.serial_number, status: r.status }));
  }

  /** Clients with the fields used to match import rows to them. */
  static async listClientsForMatching(tenantId: string, client?: PoolClient): Promise<Array<{ id: string; name: string; email: string | null; kraPin: string | null }>> {
    const res = await runnerFor(client)(`SELECT id, name, email, kra_pin FROM clients WHERE tenant_id = $1`, [tenantId]);
    return res.rows.map((r: any) => ({ id: r.id, name: r.name, email: r.email, kraPin: r.kra_pin }));
  }

  // ── Lookups ────────────────────────────────────────────────────────

  static async findByProject(projectId: string, tenantId: string, client?: PoolClient): Promise<Asset[]> {
    const res = await runnerFor(client)(
      `${DETAIL_SELECT} WHERE a.project_id = $1 AND a.tenant_id = $2 ORDER BY a.ownership, a.name`,
      [projectId, tenantId]
    );
    return res.rows.map((r: any) => this.mapRow(r));
  }

  static async findByClient(clientId: string, tenantId: string, client?: PoolClient): Promise<Asset[]> {
    const res = await runnerFor(client)(
      `${DETAIL_SELECT} WHERE a.client_id = $1 AND a.tenant_id = $2 ORDER BY a.status = 'RETURNED_TO_CLIENT', a.name`,
      [clientId, tenantId]
    );
    return res.rows.map((r: any) => this.mapRow(r));
  }

  /**
   * Unlinked client assets whose pending name matches this client but were not
   * auto-linked because more than one client shares that name.
   */
  static async findPossibleMatches(clientId: string, tenantId: string, client?: PoolClient): Promise<Asset[]> {
    const res = await runnerFor(client)(
      `${DETAIL_SELECT}
       WHERE a.tenant_id = $2 AND a.ownership = 'CLIENT' AND a.client_id IS NULL
         AND pm_norm_name(a.pending_client_name) = (SELECT pm_norm_name(name) FROM clients WHERE id = $1 AND tenant_id = $2)
       ORDER BY a.name`,
      [clientId, tenantId]
    );
    return res.rows.map((r: any) => this.mapRow(r));
  }

  static async linkToClient(assetIds: string[], clientId: string, tenantId: string, client?: PoolClient): Promise<number> {
    if (!assetIds.length) return 0;
    const res = await runnerFor(client)(
      `UPDATE assets SET client_id = $2, updated_at = NOW()
       WHERE id = ANY($1::varchar[]) AND tenant_id = $3 AND ownership = 'CLIENT' AND client_id IS NULL
         AND EXISTS (SELECT 1 FROM clients WHERE id = $2 AND tenant_id = $3)`,
      [assetIds, clientId, tenantId]
    );
    return res.rowCount || 0;
  }

  static async clientBelongsToTenant(clientId: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(`SELECT 1 FROM clients WHERE id = $1 AND tenant_id = $2`, [clientId, tenantId]);
    return (res.rowCount || 0) > 0;
  }

  static async userBelongsToTenant(userId: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(
      `SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE AND role <> 'CLIENT_PORTAL'`,
      [userId, tenantId]
    );
    return (res.rowCount || 0) > 0;
  }

  static async listClients(tenantId: string, client?: PoolClient): Promise<{ id: string; name: string }[]> {
    const res = await runnerFor(client)(
      `SELECT id, name FROM clients WHERE tenant_id = $1 AND is_active = TRUE ORDER BY name`,
      [tenantId]
    );
    return res.rows;
  }

  /** Team members who can hold equipment (no client portal accounts). */
  static async listAssignableUsers(tenantId: string, client?: PoolClient): Promise<{ id: string; name: string }[]> {
    const res = await runnerFor(client)(
      `SELECT id, NULLIF(btrim(concat_ws(' ', first_name, last_name)), '') AS name, email
       FROM users WHERE tenant_id = $1 AND is_active = TRUE AND role <> 'CLIENT_PORTAL'
       ORDER BY first_name, last_name`,
      [tenantId]
    );
    return res.rows.map((r: any) => ({ id: r.id, name: r.name || r.email }));
  }

  static async listLabels(tenantId: string, client?: PoolClient): Promise<string[]> {
    const res = await runnerFor(client)(
      `SELECT DISTINCT l FROM assets, unnest(labels) l WHERE tenant_id = $1 ORDER BY l LIMIT 200`,
      [tenantId]
    );
    return res.rows.map((r: any) => r.l);
  }

  static async listCategories(tenantId: string, client?: PoolClient): Promise<string[]> {
    const res = await runnerFor(client)(
      `SELECT DISTINCT category FROM assets WHERE tenant_id = $1 AND category IS NOT NULL ORDER BY category LIMIT 200`,
      [tenantId]
    );
    return res.rows.map((r: any) => r.category);
  }
}

// ── Import previews ──────────────────────────────────────────────────

export class AssetImportModel {
  static async create(tenantId: string, userId: string | null, fileName: string, rows: unknown, options: unknown, client?: PoolClient): Promise<string> {
    const runner = runnerFor(client);
    // Old previews are not needed once a new file is uploaded
    await runner(`DELETE FROM asset_imports WHERE tenant_id = $1 AND created_at < NOW() - INTERVAL '1 day'`, [tenantId]);
    const res = await runner(
      `INSERT INTO asset_imports (tenant_id, user_id, file_name, rows, options) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb) RETURNING id`,
      [tenantId, userId, fileName.slice(0, 255), JSON.stringify(rows), JSON.stringify(options)]
    );
    return res.rows[0].id;
  }

  /** A preview belongs to the tenant and the person who uploaded it. */
  static async find(id: string, tenantId: string, userId: string | null, client?: PoolClient): Promise<any | null> {
    const res = await runnerFor(client)(
      `SELECT * FROM asset_imports
       WHERE id = $1 AND tenant_id = $2 AND user_id IS NOT DISTINCT FROM $3 AND created_at > NOW() - INTERVAL '1 day'`,
      [id, tenantId, userId]
    );
    return res.rows[0] || null;
  }

  static async setResult(id: string, result: unknown, client?: PoolClient): Promise<void> {
    await runnerFor(client)(`UPDATE asset_imports SET result = $2::jsonb WHERE id = $1`, [id, JSON.stringify(result)]);
  }

  /** Mark done; returns false if it was already used (double submit). */
  static async markDone(id: string, result: unknown, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(
      `UPDATE asset_imports SET status = 'DONE', result = $2::jsonb WHERE id = $1 AND status = 'PREVIEW'`,
      [id, JSON.stringify(result)]
    );
    return (res.rowCount || 0) > 0;
  }
}
