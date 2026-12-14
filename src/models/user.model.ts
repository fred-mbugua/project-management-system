// ══════════════════════════════════════════════════════════════════════
// User Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { User, UserWithTenant, UserRole, ProjectScope, UserModulePermissions } from './types';

export interface CreateUserInput {
  id?: string;
  tenantId?: string | null;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  nationalId?: string | null;
  role?: UserRole;
  projectScope?: ProjectScope;
  permissions?: UserModulePermissions | null;
  mpesaNumber?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  hourlyRate?: number | null;
  fixedRate?: number | null;
  avatarUrl?: string | null;
  googleId?: string | null;
  authProvider?: 'LOCAL' | 'GOOGLE' | 'BOTH';
}

export interface UpdateTeamMemberInput {
  firstName: string;
  lastName: string;
  phone?: string | null;
  role?: UserRole;
  projectScope?: ProjectScope;
  permissions?: UserModulePermissions | null;
  hourlyRate?: number | null;
  mpesaNumber?: string | null;
  isActive?: boolean;
}

export class UserModel {
  private static mapRow(row: any): User {
    let parsedPermissions: UserModulePermissions | null = null;
    if (row.permissions) {
      if (typeof row.permissions === 'string') {
        try {
          parsedPermissions = JSON.parse(row.permissions);
        } catch {
          parsedPermissions = null;
        }
      } else if (typeof row.permissions === 'object') {
        parsedPermissions = row.permissions;
      }
    }

    return {
      id: row.id,
      tenantId: row.tenant_id,
      email: row.email,
      passwordHash: row.password_hash,
      firstName: row.first_name,
      lastName: row.last_name,
      phone: row.phone,
      nationalId: row.national_id,
      role: row.role,
      projectScope: (row.project_scope as ProjectScope) || (row.role === UserRole.TEAM_MEMBER || row.role === UserRole.CLIENT_PORTAL ? 'ASSIGNED' : 'ALL'),
      permissions: parsedPermissions,
      mpesaNumber: row.mpesa_number,
      bankName: row.bank_name,
      bankAccount: row.bank_account,
      hourlyRate: row.hourly_rate != null ? parseFloat(row.hourly_rate) : null,
      fixedRate: row.fixed_rate != null ? parseFloat(row.fixed_rate) : null,
      avatarUrl: row.avatar_url,
      googleId: row.google_id || null,
      authProvider: (row.auth_provider || 'LOCAL') as 'LOCAL' | 'GOOGLE' | 'BOTH',
      isActive: row.is_active,
      lastLoginAt: row.last_login_at ? new Date(row.last_login_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * Find user by unique ID
   */
  static async findById(id: string, client?: PoolClient): Promise<User | null> {
    const sql = `
      SELECT * FROM users
      WHERE id = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  /**
   * Find user by email (case-insensitive) with attached tenant metadata
   */
  static async findByEmail(email: string, client?: PoolClient): Promise<UserWithTenant | null> {
    const sql = `
      SELECT 
        u.*,
        t.id AS tenant_id_val,
        t.name AS tenant_name,
        t.is_active AS tenant_is_active
      FROM users u
      LEFT JOIN tenants t ON u.tenant_id = t.id
      WHERE LOWER(u.email) = LOWER($1)
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [email.trim()]);
    if (!res.rows[0]) return null;

    const row = res.rows[0];
    const user = this.mapRow(row) as UserWithTenant;

    if (row.tenant_id_val) {
      user.tenant = {
        id: row.tenant_id_val,
        name: row.tenant_name,
        isActive: row.tenant_is_active,
      };
    } else {
      user.tenant = null;
    }

    return user;
  }

  /**
   * Find user by Google OAuth subject ID with attached tenant metadata
   */
  static async findByGoogleId(googleId: string, client?: PoolClient): Promise<UserWithTenant | null> {
    const sql = `
      SELECT 
        u.*,
        t.id AS tenant_id_val,
        t.name AS tenant_name,
        t.is_active AS tenant_is_active
      FROM users u
      LEFT JOIN tenants t ON u.tenant_id = t.id
      WHERE u.google_id = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [googleId.trim()]);
    if (!res.rows[0]) return null;

    const row = res.rows[0];
    const user = this.mapRow(row) as UserWithTenant;
    user.tenant = row.tenant_id_val
      ? { id: row.tenant_id_val, name: row.tenant_name, isActive: row.tenant_is_active }
      : null;
    return user;
  }

  /**
   * Link an existing user account with a verified Google OAuth ID
   */
  static async linkGoogleAccount(
    userId: string,
    googleId: string,
    avatarUrl?: string | null,
    client?: PoolClient
  ): Promise<void> {
    const sql = `
      UPDATE users
      SET google_id = $1,
          auth_provider = CASE WHEN auth_provider = 'LOCAL' THEN 'BOTH' ELSE auth_provider END,
          avatar_url = COALESCE(avatar_url, $2),
          updated_at = NOW()
      WHERE id = $3
    `;
    const runner = client ? client.query.bind(client) : query;
    await runner(sql, [googleId.trim(), avatarUrl || null, userId]);
  }

  /**
   * Create a new user record
   */
  static async create(data: CreateUserInput, client?: PoolClient): Promise<User> {
    const sql = `
      INSERT INTO users (
        id, tenant_id, email, password_hash, first_name, last_name,
        phone, national_id, role, mpesa_number, bank_name,
        bank_account, hourly_rate, fixed_rate, avatar_url,
        project_scope, permissions, google_id, auth_provider, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
        $16, $17, $18, $19, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId || null,
      data.email.toLowerCase().trim(),
      data.passwordHash,
      data.firstName.trim(),
      data.lastName.trim(),
      data.phone || null,
      data.nationalId || null,
      data.role || UserRole.TEAM_MEMBER,
      data.mpesaNumber || null,
      data.bankName || null,
      data.bankAccount || null,
      data.hourlyRate || null,
      data.fixedRate || null,
      data.avatarUrl || null,
      data.projectScope || (data.role === UserRole.TEAM_MEMBER || data.role === UserRole.CLIENT_PORTAL ? 'ASSIGNED' : 'ALL'),
      data.permissions ? JSON.stringify(data.permissions) : null,
      data.googleId || null,
      data.authProvider || 'LOCAL',
    ];

    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  /**
   * Update full team member details & permissions
   */
  static async updateTeamMember(
    id: string,
    data: UpdateTeamMemberInput,
    client?: PoolClient
  ): Promise<User> {
    const sql = `
      UPDATE users
      SET 
        first_name = $1,
        last_name = $2,
        phone = $3,
        role = COALESCE($4, role),
        project_scope = COALESCE($5, project_scope),
        permissions = $6,
        hourly_rate = $7,
        mpesa_number = $8,
        is_active = COALESCE($9, is_active),
        updated_at = NOW()
      WHERE id = $10
      RETURNING *
    `;
    const values = [
      data.firstName.trim(),
      data.lastName.trim(),
      data.phone ? data.phone.trim() : null,
      data.role || null,
      data.projectScope || null,
      data.permissions ? JSON.stringify(data.permissions) : null,
      data.hourlyRate != null ? data.hourlyRate : null,
      data.mpesaNumber ? data.mpesaNumber.trim() : null,
      data.isActive !== undefined ? data.isActive : null,
      id,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  /**
   * Toggle user active status
   */
  static async toggleActive(id: string, client?: PoolClient): Promise<boolean> {
    const sql = `
      UPDATE users
      SET is_active = NOT is_active, updated_at = NOW()
      WHERE id = $1
      RETURNING is_active
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0]?.is_active ?? false;
  }

  /**
   * Update last login timestamp
   */
  static async updateLastLogin(id: string, client?: PoolClient): Promise<void> {
    const sql = `
      UPDATE users
      SET last_login_at = NOW(), updated_at = NOW()
      WHERE id = $1
    `;
    const runner = client ? client.query.bind(client) : query;
    await runner(sql, [id]);
  }

  /**
   * Upsert user (used primarily in seeding or sync)
   */
  static async upsert(data: CreateUserInput, client?: PoolClient): Promise<User> {
    const existing = await this.findByEmail(data.email, client);
    if (existing) {
      return existing;
    }
    return await this.create(data, client);
  }

  /**
   * Find users by tenant ID
   */
  static async findByTenant(tenantId: string, client?: PoolClient): Promise<User[]> {
    const sql = `
      SELECT * FROM users
      WHERE tenant_id = $1
      ORDER BY first_name ASC, last_name ASC
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows.map(this.mapRow);
  }

  /**
   * Find user by unique ID with attached tenant metadata
   */
  static async findByIdWithTenant(id: string, client?: PoolClient): Promise<UserWithTenant | null> {
    const sql = `
      SELECT 
        u.*,
        t.id AS tenant_id_val,
        t.name AS tenant_name,
        t.is_active AS tenant_is_active
      FROM users u
      LEFT JOIN tenants t ON u.tenant_id = t.id
      WHERE u.id = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    if (!res.rows[0]) return null;

    const row = res.rows[0];
    const user = this.mapRow(row) as UserWithTenant;

    if (row.tenant_id_val) {
      user.tenant = {
        id: row.tenant_id_val,
        name: row.tenant_name,
        isActive: row.tenant_is_active,
      };
    } else {
      user.tenant = null;
    }

    return user;
  }

  /**
   * Update user profile contact information
   */
  static async updateProfile(
    id: string,
    data: { firstName: string; lastName: string; phone?: string | null; mpesaNumber?: string | null },
    client?: PoolClient
  ): Promise<User> {
    const sql = `
      UPDATE users
      SET 
        first_name = $1,
        last_name = $2,
        phone = $3,
        mpesa_number = $4,
        updated_at = NOW()
      WHERE id = $5
      RETURNING *
    `;
    const values = [
      data.firstName.trim(),
      data.lastName.trim(),
      data.phone ? data.phone.trim() : null,
      data.mpesaNumber ? data.mpesaNumber.trim() : null,
      id,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  /**
   * Update user password hash
   */
  static async updatePassword(
    id: string,
    passwordHash: string,
    client?: PoolClient
  ): Promise<void> {
    const sql = `
      UPDATE users
      SET password_hash = $1, updated_at = NOW()
      WHERE id = $2
    `;
    const runner = client ? client.query.bind(client) : query;
    await runner(sql, [passwordHash, id]);
  }

  /**
   * Paginated team directory query with filters
   */
  static async findTeamPaginated(
    params: {
      tenantId: string | null;
      search?: string;
      startDate?: string;
      endDate?: string;
      role?: string;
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
      conditions.push(`u.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.search) {
      conditions.push(`(
        u.first_name ILIKE $${paramIdx} OR
        u.last_name ILIKE $${paramIdx} OR
        u.email ILIKE $${paramIdx} OR
        u.phone ILIKE $${paramIdx} OR
        u.role ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`u.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`u.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }
    if (params.role) {
      conditions.push(`u.role = $${paramIdx++}`);
      values.push(params.role);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(`SELECT COUNT(*)::int as total FROM users u ${whereClause}`, values);
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT u.*, t.name as tenant_name 
       FROM users u 
       LEFT JOIN tenants t ON u.tenant_id = t.id 
       ${whereClause}
       ORDER BY u.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  /**
   * Recent team payouts for a tenant
   */
  static async findRecentTeamPayouts(tenantId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT tp.*, u.first_name, u.last_name, u.mpesa_number
       FROM team_payouts tp
       JOIN users u ON tp.user_id = u.id
       WHERE tp.tenant_id = $1
       ORDER BY tp.payout_date DESC
       LIMIT 10`,
      [tenantId]
    );
    return res.rows;
  }

  static async existsForTenant(userId: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(`SELECT id FROM users WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [
      userId,
      tenantId,
    ]);
    return (res.rowCount || 0) > 0;
  }

  static async findBasicForTenant(
    userId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<{ id: string; first_name: string; last_name: string } | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, first_name, last_name FROM users WHERE id = $1 AND tenant_id = $2`,
      [userId, tenantId]
    );
    return res.rows[0] || null;
  }
}
