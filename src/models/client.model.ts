// ══════════════════════════════════════════════════════════════════════
// Client Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { Client } from './types';

export interface CreateClientInput {
  id?: string;
  tenantId: string;
  name: string;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string;
  kraPin?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

export interface UpdateClientInput {
  name: string;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string;
  kraPin?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

export class ClientModel {
  private static mapRow(row: any): Client {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      contactPerson: row.contact_person,
      email: row.email,
      phone: row.phone,
      address: row.address,
      city: row.city,
      country: row.country,
      kraPin: row.kra_pin,
      notes: row.notes,
      isActive: row.is_active,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findById(id: string, tenantId?: string | null, client?: PoolClient): Promise<Client | null> {
    let sql = `SELECT * FROM clients WHERE id = $1`;
    const params: any[] = [id];
    if (tenantId) {
      sql += ` AND tenant_id = $2`;
      params.push(tenantId);
    }
    sql += ` LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenant(tenantId: string, client?: PoolClient): Promise<Client[]> {
    const sql = `SELECT * FROM clients WHERE tenant_id = $1 ORDER BY name ASC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreateClientInput, client?: PoolClient): Promise<Client> {
    const sql = `
      INSERT INTO clients (
        id, tenant_id, name, contact_person, email, phone,
        address, city, country, kra_pin, notes, is_active, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId,
      data.name.trim(),
      data.contactPerson || null,
      data.email?.toLowerCase().trim() || null,
      data.phone || null,
      data.address || null,
      data.city || null,
      data.country || 'Kenya',
      data.kraPin || null,
      data.notes || null,
      data.isActive ?? true,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  static async update(
    id: string,
    tenantId: string | null,
    data: UpdateClientInput,
    client?: PoolClient
  ): Promise<Client | null> {
    const isSuper = tenantId === null;
    let sql: string;
    let values: any[];

    if (isSuper) {
      sql = `
        UPDATE clients SET
          name = $1,
          contact_person = $2,
          email = $3,
          phone = $4,
          address = $5,
          city = $6,
          country = COALESCE($7, 'Kenya'),
          kra_pin = $8,
          notes = $9,
          is_active = COALESCE($10, is_active),
          updated_at = NOW()
        WHERE id = $11
        RETURNING *
      `;
      values = [
        data.name.trim(),
        data.contactPerson?.trim() || null,
        data.email?.toLowerCase().trim() || null,
        data.phone?.trim() || null,
        data.address?.trim() || null,
        data.city?.trim() || null,
        data.country?.trim() || 'Kenya',
        data.kraPin?.toUpperCase().trim() || null,
        data.notes?.trim() || null,
        data.isActive !== undefined ? data.isActive : null,
        id,
      ];
    } else {
      sql = `
        UPDATE clients SET
          name = $1,
          contact_person = $2,
          email = $3,
          phone = $4,
          address = $5,
          city = $6,
          country = COALESCE($7, 'Kenya'),
          kra_pin = $8,
          notes = $9,
          is_active = COALESCE($10, is_active),
          updated_at = NOW()
        WHERE id = $11 AND tenant_id = $12
        RETURNING *
      `;
      values = [
        data.name.trim(),
        data.contactPerson?.trim() || null,
        data.email?.toLowerCase().trim() || null,
        data.phone?.trim() || null,
        data.address?.trim() || null,
        data.city?.trim() || null,
        data.country?.trim() || 'Kenya',
        data.kraPin?.toUpperCase().trim() || null,
        data.notes?.trim() || null,
        data.isActive !== undefined ? data.isActive : null,
        id,
        tenantId,
      ];
    }

    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async toggleActive(id: string, tenantId?: string | null, client?: PoolClient): Promise<boolean> {
    const isSuper = !tenantId;
    let sql = `
      UPDATE clients
      SET is_active = NOT is_active, updated_at = NOW()
      WHERE id = $1
    `;
    const values: any[] = [id];
    if (!isSuper) {
      sql += ` AND tenant_id = $2`;
      values.push(tenantId);
    }
    sql += ` RETURNING is_active`;

    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0]?.is_active ?? false;
  }

  static async upsert(data: CreateClientInput, client?: PoolClient): Promise<Client> {
    if (data.id) {
      const existing = await this.findById(data.id, data.tenantId, client);
      if (existing) return existing;
    }
    return await this.create(data, client);
  }

  static async findPaginatedWithCounts(
    params: {
      tenantId: string | null;
      search?: string;
      startDate?: string;
      endDate?: string;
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
      conditions.push(`c.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.search) {
      conditions.push(`(
        c.name ILIKE $${paramIdx} OR
        c.contact_person ILIKE $${paramIdx} OR
        c.email ILIKE $${paramIdx} OR
        c.phone ILIKE $${paramIdx} OR
        c.kra_pin ILIKE $${paramIdx} OR
        c.city ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`c.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`c.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(
      `SELECT COUNT(*)::int as total FROM clients c ${whereClause}`,
      values
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT 
        c.*,
        (SELECT COUNT(*)::int FROM projects p WHERE p.client_id = c.id) as project_count,
        (SELECT COUNT(*)::int FROM invoices i WHERE i.client_id = c.id) as invoice_count
       FROM clients c
       ${whereClause}
       ORDER BY c.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  static async existsForTenant(
    clientId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<boolean> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id FROM clients WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [clientId, tenantId]
    );
    return (res.rowCount || 0) > 0;
  }

  static async findActiveForSelect(tenantId: string | null, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = tenantId
      ? await runner(
          `SELECT id, name, kra_pin FROM clients WHERE tenant_id = $1 AND is_active = TRUE ORDER BY name ASC`,
          [tenantId]
        )
      : await runner(`SELECT id, name, kra_pin FROM clients WHERE is_active = TRUE ORDER BY name ASC`);
    return res.rows;
  }

  static async findForEditSelect(
    tenantId: string,
    currentClientId?: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    if (currentClientId) {
      const res = await runner(
        `SELECT id, name, is_active FROM clients
         WHERE tenant_id = $1 AND (is_active = TRUE OR id = $2)
         ORDER BY name ASC`,
        [tenantId, currentClientId]
      );
      return res.rows;
    }
    const res = await runner(
      `SELECT id, name, kra_pin FROM clients WHERE tenant_id = $1 ORDER BY name ASC`,
      [tenantId]
    );
    return res.rows;
  }

  static async findForProjectEdit(
    tenantId: string,
    currentClientId: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM clients WHERE tenant_id = $1 AND (is_active = TRUE OR id = $2) ORDER BY name ASC`,
      [tenantId, currentClientId]
    );
    return res.rows;
  }

  static async findActiveRawByTenant(
    tenantId: string | undefined | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM clients WHERE tenant_id = $1 AND is_active = TRUE ORDER BY name ASC`,
      [tenantId]
    );
    return res.rows;
  }
}
