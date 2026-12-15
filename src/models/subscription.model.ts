// ══════════════════════════════════════════════════════════════════════
// Subscription Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import { SmsModel } from './sms.model';
import {
  SubscriptionPlan,
  TenantSubscription,
  SubscriptionTier,
  SubscriptionStatus,
} from './types';

export interface CreateSubscriptionPlanInput {
  id?: string;
  name: string;
  tier: SubscriptionTier;
  monthlyPrice: number;
  annualPrice: number;
  price?: number;
  priceUsd?: number | null;
  frequency?: string;
  intervalMonths?: number;
  description?: string;
  maxUsers: number;
  maxProjects: number;
  maxStorageMb?: number;
  freePlatformEmailsPerMonth?: number;
  freePlatformWhatsappPerMonth?: number;
  features?: Record<string, any> | null;
  isActive?: boolean;
}

export interface CreateTenantSubscriptionInput {
  id?: string;
  tenantId: string;
  planId: string;
  status?: SubscriptionStatus;
  billingCycle?: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  autoRenew?: boolean;
  mpesaReceiptNo?: string | null;
}

export class SubscriptionModel {
  private static mapPlanRow(row: any): SubscriptionPlan {
    return {
      id: row.id,
      name: row.name,
      tier: row.tier,
      monthlyPrice: parseFloat(row.monthly_price || 0),
      annualPrice: parseFloat(row.annual_price || 0),
      price: row.price ? parseFloat(row.price) : parseFloat(row.monthly_price || 0),
      priceUsd:
        row.price_usd !== null && row.price_usd !== undefined && String(row.price_usd).trim() !== ''
          ? parseFloat(row.price_usd)
          : null,
      frequency: row.frequency || 'MONTHLY',
      intervalMonths: row.interval_months ? parseInt(row.interval_months, 10) : 1,
      description: row.description,
      maxUsers: row.max_users,
      maxProjects: row.max_projects,
      maxStorageMb: row.max_storage_mb,
      freePlatformEmailsPerMonth:
        row.free_platform_emails_per_month != null ? parseInt(String(row.free_platform_emails_per_month), 10) : 50,
      freePlatformWhatsappPerMonth:
        row.free_platform_whatsapp_per_month != null ? parseInt(String(row.free_platform_whatsapp_per_month), 10) : 20,
      features: row.features,
      isActive: row.is_active,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private static mapSubscriptionRow(row: any): TenantSubscription {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      planId: row.plan_id,
      status: row.status,
      billingCycle: row.billing_cycle,
      currentPeriodStart: new Date(row.current_period_start),
      currentPeriodEnd: new Date(row.current_period_end),
      autoRenew: row.auto_renew,
      mpesaReceiptNo: row.mpesa_receipt_no,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * Find subscription plan by Tier
   */
  static async findPlanByTier(
    tier: SubscriptionTier,
    client?: PoolClient
  ): Promise<SubscriptionPlan | null> {
    const sql = `
      SELECT * FROM subscription_plans
      WHERE tier = $1 AND is_active = TRUE
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tier]);
    return res.rows[0] ? this.mapPlanRow(res.rows[0]) : null;
  }

  /**
   * Find subscription plan by ID
   */
  static async findPlanById(id: string, client?: PoolClient): Promise<SubscriptionPlan | null> {
    const sql = `
      SELECT * FROM subscription_plans
      WHERE id = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapPlanRow(res.rows[0]) : null;
  }

  /**
   * Find all active subscription plans ordered by price
   */
  static async findAllActivePlans(client?: PoolClient): Promise<SubscriptionPlan[]> {
    const sql = `
      SELECT * FROM subscription_plans
      WHERE is_active = TRUE
      ORDER BY monthly_price ASC
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql);
    return res.rows.map((row: any) => this.mapPlanRow(row));
  }

  /**
   * Create a subscription plan
   */
  static async createPlan(
    data: CreateSubscriptionPlanInput,
    client?: PoolClient
  ): Promise<SubscriptionPlan> {
    const sql = `
      INSERT INTO subscription_plans (
        id, name, tier, monthly_price, annual_price,
        price, price_usd, frequency, interval_months, description,
        max_users, max_projects, max_storage_mb,
        free_platform_emails_per_month, free_platform_whatsapp_per_month,
        features, is_active, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $17, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.name,
      data.tier,
      data.monthlyPrice,
      data.annualPrice,
      data.price ?? data.monthlyPrice,
      data.frequency || 'MONTHLY',
      data.intervalMonths || 1,
      data.description || null,
      data.maxUsers,
      data.maxProjects,
      data.maxStorageMb ?? 500,
      data.freePlatformEmailsPerMonth ?? 50,
      data.freePlatformWhatsappPerMonth ?? 20,
      data.features ? JSON.stringify(data.features) : null,
      data.isActive ?? true,
      data.priceUsd !== undefined ? data.priceUsd : null,
    ];

    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapPlanRow(res.rows[0]);
  }

  /**
   * Upsert subscription plan (for seeds)
   */
  static async upsertPlan(
    data: CreateSubscriptionPlanInput,
    client?: PoolClient
  ): Promise<SubscriptionPlan> {
    if (data.id) {
      const existing = await this.findPlanById(data.id, client);
      if (existing) return existing;
    }
    return await this.createPlan(data, client);
  }

  /**
   * Create a tenant subscription
   */
  static async createTenantSubscription(
    data: CreateTenantSubscriptionInput,
    client?: PoolClient
  ): Promise<TenantSubscription> {
    const sql = `
      INSERT INTO tenant_subscriptions (
        id, tenant_id, plan_id, status, billing_cycle,
        current_period_start, current_period_end, auto_renew, mpesa_receipt_no, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId,
      data.planId,
      data.status || SubscriptionStatus.TRIAL,
      data.billingCycle || 'monthly',
      data.currentPeriodStart,
      data.currentPeriodEnd,
      data.autoRenew ?? true,
      data.mpesaReceiptNo || null,
    ];

    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapSubscriptionRow(res.rows[0]);
  }

  /**
   * Find subscription by tenant ID
   */
  static async findByTenantId(
    tenantId: string,
    client?: PoolClient
  ): Promise<TenantSubscription | null> {
    const sql = `
      SELECT * FROM tenant_subscriptions
      WHERE tenant_id = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows[0] ? this.mapSubscriptionRow(res.rows[0]) : null;
  }

  /**
   * Upsert tenant subscription (for seeds)
   */
  static async upsertTenantSubscription(
    data: CreateTenantSubscriptionInput,
    client?: PoolClient
  ): Promise<TenantSubscription> {
    const existing = await this.findByTenantId(data.tenantId, client);
    if (existing) return existing;
    return await this.createTenantSubscription(data, client);
  }

  /**
   * Check tenant subscription resource limits (users, projects, storage)
   */
  static async checkTenantResourceLimit(
    tenantId: string,
    resource: 'users' | 'projects' | 'storage',
    incomingAmount: number = 1
  ): Promise<{ allowed: boolean; current: number; max: number; isExempt: boolean; message?: string }> {
    const subRes = await query(
      `SELECT 
         t.subscription_exempt,
         COALESCE(sp.max_users, 3)::int as max_users,
         COALESCE(sp.max_projects, 5)::int as max_projects,
         COALESCE(sp.max_storage_mb, 500)::int as max_storage_mb,
         sp.name as plan_name
       FROM tenants t
       LEFT JOIN tenant_subscriptions ts ON t.id = ts.tenant_id
       LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
       WHERE t.id = $1
       LIMIT 1`,
      [tenantId]
    );

    const isExempt = Boolean(subRes.rows[0]?.subscription_exempt);
    const planName = subRes.rows[0]?.plan_name || 'Standard Plan';
    const maxUsers = subRes.rows[0]?.max_users || 3;
    const maxProjects = subRes.rows[0]?.max_projects || 5;
    const maxStorageMb = subRes.rows[0]?.max_storage_mb || 500;

    if (isExempt) {
      return { allowed: true, current: 0, max: 999999, isExempt: true };
    }

    if (resource === 'users') {
      const countRes = await query(
        `SELECT COUNT(*)::int as count FROM users WHERE tenant_id = $1 AND is_active = TRUE`,
        [tenantId]
      );
      const current = countRes.rows[0]?.count || 0;
      const allowed = (current + incomingAmount) <= maxUsers;
      return {
        allowed,
        current,
        max: maxUsers,
        isExempt: false,
        message: allowed
          ? undefined
          : `Team member limit reached (${current} of ${maxUsers} active members allowed on ${planName}). Please upgrade your subscription plan to add more members.`,
      };
    }

    if (resource === 'projects') {
      const countRes = await query(
        `SELECT COUNT(*)::int as count FROM projects WHERE tenant_id = $1 AND status != 'CANCELLED'`,
        [tenantId]
      );
      const current = countRes.rows[0]?.count || 0;
      const allowed = (current + incomingAmount) <= maxProjects;
      return {
        allowed,
        current,
        max: maxProjects,
        isExempt: false,
        message: allowed
          ? undefined
          : `Project limit reached (${current} of ${maxProjects} active projects allowed on ${planName}). Please upgrade your subscription plan to create more projects.`,
      };
    }

    if (resource === 'storage') {
      const docsRes = await query(
        `SELECT COALESCE(SUM(file_size), 0)::bigint as total_bytes FROM project_documents WHERE tenant_id = $1`,
        [tenantId]
      );
      const usedBytes = parseInt(docsRes.rows[0]?.total_bytes || '0', 10);
      const usedMb = Number((usedBytes / (1024 * 1024)).toFixed(2));
      const allowed = (usedMb + incomingAmount) <= maxStorageMb;
      return {
        allowed,
        current: usedMb,
        max: maxStorageMb,
        isExempt: false,
        message: allowed
          ? undefined
          : `Storage quota limit reached (${usedMb} MB used of ${maxStorageMb} MB allocated on ${planName}). Please upgrade your subscription plan to upload additional files.`,
      };
    }

    return { allowed: true, current: 0, max: 999999, isExempt: false };
  }

  /**
   * Find tenant subscription joined with plan metadata (for tenant middleware)
   */
  static async findByTenantWithPlan(tenantId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT ts.*, sp.name as plan_name, sp.tier as plan_tier 
       FROM tenant_subscriptions ts 
       LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id 
       WHERE ts.tenant_id = $1 LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] || null;
  }

  /**
   * Find active non-exempt subscriptions expiring within the next 3 days
   */
  static async findExpiringWithin3Days(client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(`
      SELECT 
        ts.id as subscription_id,
        ts.tenant_id,
        ts.current_period_start,
        ts.current_period_end,
        ts.plan_id,
        ts.auto_renew,
        ts.last_auto_charge_attempt_at,
        t.name as tenant_name,
        t.email as tenant_email,
        sp.name as plan_name,
        COALESCE(sp.price, sp.monthly_price, 0)::numeric as plan_price,
        u.id as owner_id,
        u.email as owner_email,
        u.first_name as owner_first_name,
        u.last_name as owner_last_name
      FROM tenant_subscriptions ts
      JOIN tenants t ON ts.tenant_id = t.id
      JOIN subscription_plans sp ON ts.plan_id = sp.id
      LEFT JOIN users u ON u.tenant_id = t.id AND u.role = 'TENANT_OWNER'
      WHERE ts.status = 'ACTIVE'
        AND ts.current_period_end > NOW()
        AND ts.current_period_end <= NOW() + INTERVAL '3 days 2 hours'
        AND (t.subscription_exempt IS NOT TRUE)
    `);
    return res.rows;
  }

  /**
   * Check whether a daily reminder has already been sent today for this subscription
   */
  static async hasReminderSentToday(subscriptionId: string, client?: PoolClient): Promise<boolean> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id FROM subscription_reminder_logs
       WHERE subscription_id = $1 AND sent_date = CURRENT_DATE
       LIMIT 1`,
      [subscriptionId]
    );
    return res.rows.length > 0;
  }

  /**
   * Record that a reminder email was sent today for a subscription
   */
  static async recordReminderSent(
    tenantId: string,
    subscriptionId: string,
    daysRemaining: number,
    recipientEmail: string,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `INSERT INTO subscription_reminder_logs (
         id, tenant_id, subscription_id, days_remaining, sent_date, recipient_email, created_at
       ) VALUES (
         gen_random_uuid()::text, $1, $2, $3, CURRENT_DATE, $4, NOW()
       )
       ON CONFLICT (subscription_id, sent_date) DO NOTHING`,
      [tenantId, subscriptionId, daysRemaining, recipientEmail]
    );
    await runner(
      `UPDATE tenant_subscriptions SET last_reminder_sent_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [subscriptionId]
    );
  }

  /**
   * Find active non-exempt subscriptions whose current period has already expired
   */
  static async findExpiredActiveSubscriptions(client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(`
      SELECT 
        ts.id as subscription_id,
        ts.tenant_id,
        ts.current_period_start,
        ts.current_period_end,
        ts.plan_id,
        ts.auto_renew,
        ts.last_auto_charge_attempt_at,
        t.name as tenant_name,
        t.email as tenant_email,
        t.is_active as tenant_is_active,
        sp.name as plan_name,
        COALESCE(sp.price, sp.monthly_price, 0)::numeric as plan_price,
        COALESCE(sp.interval_months, 1)::int as interval_months,
        sp.frequency as plan_frequency,
        u.id as owner_id,
        u.email as owner_email,
        u.first_name as owner_first_name,
        u.last_name as owner_last_name
      FROM tenant_subscriptions ts
      JOIN tenants t ON ts.tenant_id = t.id
      JOIN subscription_plans sp ON ts.plan_id = sp.id
      LEFT JOIN users u ON u.tenant_id = t.id AND u.role = 'TENANT_OWNER'
      WHERE ts.status = 'ACTIVE' 
        AND ts.current_period_end < NOW()
        AND (t.subscription_exempt IS NOT TRUE)
        AND (t.billing_mode IS NULL OR t.billing_mode <> 'PAY_PER_DOC')
    `);
    return res.rows;
  }

  /**
   * Find latest unpaid renewal invoice for a tenant
   */
  static async findLatestUnpaidInvoice(tenantId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM subscription_invoices WHERE tenant_id = $1 AND status = 'UNPAID' ORDER BY created_at DESC LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] || null;
  }

  /**
   * Atomically deactivate expired tenant, mark subscription EXPIRED, optionally create renewal invoice, and write audit log
   */
  static async expireTenantSubscriptionTx(params: {
    tenantId: string;
    tenantName: string;
    subscriptionId: string;
    planId: string;
    planName: string;
    invoiceNumber: string;
    amount: number;
    periodStart: Date;
    periodEnd: Date;
    dueDate: Date;
    paymentInstructions: string;
    createInvoice: boolean;
  }): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tenants SET is_active = FALSE, updated_at = NOW() WHERE id = $1`,
        [params.tenantId]
      );

      await client.query(
        `UPDATE tenant_subscriptions SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
        [params.subscriptionId]
      );

      if (params.createInvoice) {
        const inserted = await client.query(
          `INSERT INTO subscription_invoices (
            id, tenant_id, plan_id, invoice_number,
            amount, tax_amount, total_amount, status,
            billing_period_start, billing_period_end, due_date,
            payment_instructions, updated_at
          ) VALUES (
            gen_random_uuid()::text, $1, $2, $3,
            $4, 0, $4, 'UNPAID',
            $5, $6, $7,
            $8, NOW()
          )
          RETURNING id`,
          [
            params.tenantId,
            params.planId,
            params.invoiceNumber,
            params.amount,
            params.periodStart,
            params.periodEnd,
            params.dueDate,
            params.paymentInstructions,
          ]
        );
        // Platform SMS used since the last invoice is billed on this renewal invoice.
        await SmsModel.attachUnbilledToSubscriptionInvoice(client, params.tenantId, inserted.rows[0].id);
      }

      await client.query(
        `INSERT INTO audit_logs (
          id, tenant_id, action, entity_type, entity_id, description, metadata, created_at
        ) VALUES (
          gen_random_uuid()::text, $1, 'UPDATE', 'TENANT_SUBSCRIPTION', $2, $3, $4, NOW()
        )`,
        [
          params.tenantId,
          params.subscriptionId,
          `Subscription expired for ${params.tenantName}. Account marked for renewal and invoice ${params.invoiceNumber} issued.`,
          JSON.stringify({
            invoiceNumber: params.invoiceNumber,
            amount: params.amount,
            planName: params.planName,
            dueDate: params.dueDate,
          }),
        ]
      );
    });
  }

  static async findAllActivePlansRaw(client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(`SELECT * FROM subscription_plans WHERE is_active = TRUE ORDER BY monthly_price ASC`);
    return res.rows;
  }

  static async findAllPlansWithActiveCounts(client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(`
      SELECT 
        sp.*,
        (SELECT COUNT(*)::int FROM tenant_subscriptions ts WHERE ts.plan_id = sp.id AND ts.status = 'ACTIVE') as active_count
      FROM subscription_plans sp
      ORDER BY monthly_price ASC
    `);
    return res.rows;
  }

  static async updatePlan(
    planId: string,
    data: {
      name: string | null;
      tier: SubscriptionTier | null;
      price: number;
      priceUsd?: number | null;
      hasPriceUsdField?: boolean;
      monthlyPrice: number;
      annualPrice: number;
      frequency: string | null;
      intervalMonths: number;
      maxUsers: number | null;
      maxProjects: number | null;
      maxStorageMb: number | null;
      freePlatformEmailsPerMonth?: number | null;
      freePlatformWhatsappPerMonth?: number | null;
      description: string | null;
    },
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE subscription_plans
       SET name = COALESCE($1, name),
           tier = COALESCE($2, tier),
           price = $3,
           monthly_price = $4,
           annual_price = $5,
           frequency = COALESCE($6, frequency),
           interval_months = $7,
           max_users = COALESCE($8, max_users),
           max_projects = COALESCE($9, max_projects),
           max_storage_mb = COALESCE($10, max_storage_mb),
           description = COALESCE($11, description),
           free_platform_emails_per_month = COALESCE($13, free_platform_emails_per_month),
           free_platform_whatsapp_per_month = COALESCE($14, free_platform_whatsapp_per_month),
           price_usd = CASE WHEN $15::boolean THEN $16::numeric ELSE price_usd END,
           updated_at = NOW()
       WHERE id = $12`,
      [
        data.name,
        data.tier,
        data.price,
        data.monthlyPrice,
        data.annualPrice,
        data.frequency,
        data.intervalMonths,
        data.maxUsers,
        data.maxProjects,
        data.maxStorageMb,
        data.description,
        planId,
        data.freePlatformEmailsPerMonth !== undefined ? data.freePlatformEmailsPerMonth : null,
        data.freePlatformWhatsappPerMonth !== undefined ? data.freePlatformWhatsappPerMonth : null,
        Boolean(data.hasPriceUsdField),
        data.priceUsd !== undefined ? data.priceUsd : null,
      ]
    );
  }

  static async togglePlanActive(planId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`UPDATE subscription_plans SET is_active = NOT is_active, updated_at = NOW() WHERE id = $1`, [planId]);
  }

  static async findDetailedByTenantId(tenantId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT 
        ts.id as subscription_id,
        ts.tenant_id,
        ts.plan_id,
        ts.status as subscription_status,
        ts.billing_cycle,
        ts.current_period_start,
        ts.current_period_end,
        ts.created_at,
        ts.auto_renew,
        ts.mpesa_receipt_no,
        ts.last_billing_error,
        ts.last_billing_error_at,
        ts.last_auto_charge_attempt_at,
        sp.id as plan_id,
        sp.name as plan_name,
        sp.tier as plan_tier,
        COALESCE(sp.price, sp.monthly_price, 0)::numeric as plan_price,
        sp.price_usd as plan_price_usd,
        sp.frequency as plan_frequency,
        sp.interval_months,
        sp.max_users,
        sp.max_projects,
        sp.max_storage_mb,
        COALESCE(sp.free_platform_emails_per_month, 50)::int as free_platform_emails_per_month,
        COALESCE(sp.free_platform_whatsapp_per_month, 20)::int as free_platform_whatsapp_per_month,
        sp.features
       FROM tenant_subscriptions ts
       JOIN subscription_plans sp ON ts.plan_id = sp.id
       WHERE ts.tenant_id = $1
       LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] || null;
  }

  static async getTenantResourceUsageCounts(
    tenantId: string,
    client?: PoolClient
  ): Promise<{ usersCount: number; projectsCount: number; storageBytes: number }> {
    const runner = client ? client.query.bind(client) : query;
    const [usersRes, projectsRes, storageRes] = await Promise.all([
      runner(`SELECT COUNT(*)::int as count FROM users WHERE tenant_id = $1 AND is_active = TRUE`, [tenantId]),
      runner(`SELECT COUNT(*)::int as count FROM projects WHERE tenant_id = $1 AND status != 'CANCELLED'`, [tenantId]),
      runner(
        `SELECT COALESCE(SUM(file_size), 0)::bigint as total_bytes 
         FROM project_documents pd 
         JOIN projects p ON pd.project_id = p.id 
         WHERE p.tenant_id = $1`,
        [tenantId]
      ),
    ]);
    return {
      usersCount: usersRes.rows[0]?.count || 0,
      projectsCount: projectsRes.rows[0]?.count || 0,
      storageBytes: parseInt(storageRes.rows[0]?.total_bytes || '0', 10),
    };
  }

  /**
   * Fetch tenant's monthly free platform notification quotas based on plan / billing mode
   */
  static async getTenantNotificationAllowance(
    tenantId: string,
    client?: PoolClient
  ): Promise<{
    billingMode: 'SUBSCRIPTION' | 'PAY_PER_DOC';
    subscriptionExempt: boolean;
    planName: string;
    freePlatformEmailsPerMonth: number;
    freePlatformWhatsappPerMonth: number;
  }> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT
        t.billing_mode,
        t.subscription_exempt,
        sp.name AS plan_name,
        sp.free_platform_emails_per_month,
        sp.free_platform_whatsapp_per_month
       FROM tenants t
       LEFT JOIN tenant_subscriptions ts ON ts.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
       WHERE t.id = $1
       LIMIT 1`,
      [tenantId]
    );
    const row = res.rows[0] || {};
    const billingMode = row.billing_mode === 'PAY_PER_DOC' ? 'PAY_PER_DOC' : 'SUBSCRIPTION';
    return {
      billingMode,
      subscriptionExempt: Boolean(row.subscription_exempt),
      planName: billingMode === 'PAY_PER_DOC' ? 'Pay-Per-Document' : (row.plan_name || 'Standard Plan'),
      freePlatformEmailsPerMonth:
        row.free_platform_emails_per_month != null
          ? Math.max(0, parseInt(String(row.free_platform_emails_per_month), 10))
          : 50,
      freePlatformWhatsappPerMonth:
        row.free_platform_whatsapp_per_month != null
          ? Math.max(0, parseInt(String(row.free_platform_whatsapp_per_month), 10))
          : 20,
    };
  }

  static async findSubscriptionInvoicesByTenant(tenantId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT si.*, sp.name as plan_name, sp.price_usd as plan_price_usd
       FROM subscription_invoices si
       LEFT JOIN subscription_plans sp ON si.plan_id = sp.id
       WHERE si.tenant_id = $1
       ORDER BY si.created_at DESC`,
      [tenantId]
    );
    return res.rows;
  }

  static async findLatestUnpaidInvoiceWithPlan(tenantId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT 
        si.*,
        sp.name as plan_name,
        sp.tier as plan_tier,
        sp.price_usd as plan_price_usd,
        COALESCE(sp.interval_months, 1)::int as interval_months
       FROM subscription_invoices si
       LEFT JOIN subscription_plans sp ON si.plan_id = sp.id
       WHERE si.tenant_id = $1 AND si.status = 'UNPAID'
       ORDER BY si.created_at DESC
       LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] || null;
  }

  static async updateSubscriptionInvoicePlan(
    invoiceId: string,
    planId: string,
    amount: number,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE subscription_invoices 
       SET plan_id = $1, amount = $2, total_amount = $2, updated_at = NOW() 
       WHERE id = $3`,
      [planId, amount, invoiceId]
    );
  }

  static async findCurrentPlanForTenant(tenantId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT ts.plan_id, ts.current_period_end, sp.name as plan_name,
              COALESCE(sp.price, sp.monthly_price, 0)::numeric as plan_price, sp.price_usd as plan_price_usd, sp.interval_months
       FROM tenant_subscriptions ts
       JOIN subscription_plans sp ON ts.plan_id = sp.id
       WHERE ts.tenant_id = $1 LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] || null;
  }

  static async findCheapestActivePlanRaw(client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM subscription_plans WHERE is_active = TRUE ORDER BY monthly_price ASC LIMIT 1`
    );
    return res.rows[0] || null;
  }

  static async createSubscriptionInvoice(
    data: {
      tenantId: string;
      planId: string;
      invoiceNumber: string;
      amount: number;
      periodStart: Date;
      periodEnd: Date;
      dueDate: Date;
    },
    client?: PoolClient
  ): Promise<any> {
    if (!client) {
      return withTransaction((tx) => this.createSubscriptionInvoice(data, tx));
    }
    const res = await client.query(
      `INSERT INTO subscription_invoices (
        id, tenant_id, plan_id, invoice_number,
        amount, tax_amount, total_amount, status,
        billing_period_start, billing_period_end, due_date,
        updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3,
        $4, 0, $4, 'UNPAID',
        $5, $6, $7,
        NOW()
      )
      RETURNING *`,
      [
        data.tenantId,
        data.planId,
        data.invoiceNumber,
        data.amount,
        data.periodStart,
        data.periodEnd,
        data.dueDate,
      ]
    );
    // Platform SMS used since the last invoice is billed on this invoice.
    const sms = await SmsModel.attachUnbilledToSubscriptionInvoice(client, data.tenantId, res.rows[0].id);
    if (sms.count === 0) return res.rows[0];
    const refreshed = await client.query(`SELECT * FROM subscription_invoices WHERE id = $1`, [res.rows[0].id]);
    return refreshed.rows[0];
  }

  static async findTenantOwnerContact(
    tenantId: string,
    client?: PoolClient
  ): Promise<{ email?: string; phone?: string; first_name?: string; last_name?: string } | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT phone, email, first_name, last_name FROM users WHERE tenant_id = $1 AND role = 'TENANT_OWNER' LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] || null;
  }

  static async findUnpaidSubscriptionInvoiceById(
    invoiceId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM subscription_invoices WHERE id = $1 AND tenant_id = $2 AND status = 'UNPAID'`,
      [invoiceId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async saveSubscriptionInvoiceStkCheckout(
    invoiceId: string,
    checkoutRequestId: string,
    phoneNumber: string,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE subscription_invoices 
       SET mpesa_checkout_request_id = $1, mpesa_phone_number = $2, updated_at = NOW() 
       WHERE id = $3`,
      [checkoutRequestId, phoneNumber, invoiceId]
    );
  }

  static async findSubscriptionInvoiceWithDetails(
    invoiceId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT 
        si.*,
        sp.name as plan_name,
        sp.price_usd as plan_price_usd,
        COALESCE(sp.interval_months, 1)::int as interval_months,
        t.name as tenant_name,
        t.email as tenant_email
       FROM subscription_invoices si
       JOIN tenants t ON si.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON si.plan_id = sp.id
       WHERE si.id = $1 AND si.tenant_id = $2`,
      [invoiceId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async settleSubscriptionPaymentTx(params: {
    tenantId: string;
    tenantName: string;
    invoiceId: string;
    invoiceNumber: string;
    planId: string;
    amount: number;
    intervalMonths: number;
    method: string;
    cleanRef: string;
    phoneNumber: string | null;
  }): Promise<{ newExpiryDate: Date }> {
    let newExpiryDate = new Date();
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE subscription_invoices
         SET status = 'PAID',
             paid_at = NOW(),
             payment_method = $1,
             payment_reference = $2,
             mpesa_phone_number = COALESCE($3, mpesa_phone_number),
             updated_at = NOW()
         WHERE id = $4`,
        [params.method, params.cleanRef, params.phoneNumber, params.invoiceId]
      );

      const subRes = await client.query(
        `SELECT * FROM tenant_subscriptions WHERE tenant_id = $1 LIMIT 1`,
        [params.tenantId]
      );
      const currentSub = subRes.rows[0];

      const now = new Date();
      let periodStart = now;
      let periodEnd = new Date(now);

      if (currentSub && currentSub.current_period_end) {
        const currentEnd = new Date(currentSub.current_period_end);
        if (currentEnd > now) {
          periodStart = new Date(currentSub.current_period_start || now);
          periodEnd = new Date(currentEnd);
          periodEnd.setMonth(periodEnd.getMonth() + params.intervalMonths);
        } else {
          periodEnd.setMonth(periodEnd.getMonth() + params.intervalMonths);
        }
      } else {
        periodEnd.setMonth(periodEnd.getMonth() + params.intervalMonths);
      }

      newExpiryDate = periodEnd;

      if (currentSub) {
        await client.query(
          `UPDATE tenant_subscriptions
           SET plan_id = COALESCE($1, plan_id),
               status = 'ACTIVE',
               current_period_start = $2,
               current_period_end = $3,
               mpesa_receipt_no = $4,
               last_billing_error = NULL,
               last_billing_error_at = NULL,
               updated_at = NOW()
           WHERE tenant_id = $5`,
          [params.planId, periodStart, periodEnd, params.cleanRef, params.tenantId]
        );
      } else {
        await client.query(
          `INSERT INTO tenant_subscriptions (
            id, tenant_id, plan_id, status, billing_cycle,
            current_period_start, current_period_end, auto_renew,
            mpesa_receipt_no, updated_at
          ) VALUES (
            gen_random_uuid()::text, $1, $2, 'ACTIVE', 'monthly',
            $3, $4, TRUE,
            $5, NOW()
          )`,
          [params.tenantId, params.planId, periodStart, periodEnd, params.cleanRef]
        );
      }

      await client.query(
        `UPDATE tenants SET is_active = TRUE, billing_mode = 'SUBSCRIPTION', updated_at = NOW() WHERE id = $1`,
        [params.tenantId]
      );

      await client.query(
        `INSERT INTO audit_logs (
          id, tenant_id, action, entity_type, entity_id, description, metadata, created_at
        ) VALUES (
          gen_random_uuid()::text, $1, 'UPDATE', 'TENANT_SUBSCRIPTION', $2, $3, $4, NOW()
        )`,
        [
          params.tenantId,
          params.invoiceId,
          `Subscription payment confirmed (${params.cleanRef}) for ${params.tenantName}. Workspace reactivated until ${periodEnd.toISOString()}.`,
          JSON.stringify({
            invoiceNumber: params.invoiceNumber,
            amount: params.amount,
            cleanRef: params.cleanRef,
            method: params.method,
          }),
        ]
      );
    });

    return { newExpiryDate };
  }

  static async findSubscriptionInvoiceStatus(
    invoiceId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, status, payment_reference, paid_at FROM subscription_invoices WHERE id = $1 AND tenant_id = $2`,
      [invoiceId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async switchTenantToPayPerDoc(tenantId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE tenants SET billing_mode = 'PAY_PER_DOC', is_active = TRUE, updated_at = NOW() WHERE id = $1`,
      [tenantId]
    );
  }

  static async cancelTenantSubscriptionTx(
    tenantId: string,
    actorUserId: string | undefined,
    actorFirstName: string
  ): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tenant_subscriptions 
         SET status = 'CANCELLED', auto_renew = FALSE, updated_at = NOW() 
         WHERE tenant_id = $1`,
        [tenantId]
      );

      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, description, created_at)
         VALUES (gen_random_uuid()::text, $1, $2, 'UPDATE', 'TenantSubscription', $1, $3, NOW())`,
        [
          tenantId,
          actorUserId,
          `User "${actorFirstName}" cancelled the organization subscription. New transactions and document downloads/printing are restricted until renewal.`,
        ]
      );
    });
  }

  static async recordBillingError(
    tenantId: string,
    errorMessage: string,
    markAutoAttempt = false
  ): Promise<void> {
    await query(
      `UPDATE tenant_subscriptions
       SET last_billing_error = $1,
           last_billing_error_at = NOW(),
           last_auto_charge_attempt_at = CASE WHEN $2 THEN NOW() ELSE last_auto_charge_attempt_at END,
           updated_at = NOW()
       WHERE tenant_id = $3`,
      [errorMessage.slice(0, 600), markAutoAttempt, tenantId]
    );
  }

  static async clearBillingError(tenantId: string): Promise<void> {
    await query(
      `UPDATE tenant_subscriptions
       SET last_billing_error = NULL,
           last_billing_error_at = NULL,
           updated_at = NOW()
       WHERE tenant_id = $1`,
      [tenantId]
    );
  }

  static async setAutoRenew(tenantId: string, autoRenew: boolean): Promise<void> {
    await query(
      `UPDATE tenant_subscriptions
       SET auto_renew = $1, updated_at = NOW()
       WHERE tenant_id = $2`,
      [autoRenew, tenantId]
    );
  }
}
