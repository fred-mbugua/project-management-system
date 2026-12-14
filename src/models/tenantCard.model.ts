// ══════════════════════════════════════════════════════════════════════
// Tenant Saved Payment Cards & Card Charge Attempts Model
// PCI-DSS compliant: stores ONLY tokenized Paystack authorization codes
// and masked card metadata (brand, last4, expiry, bank) — NEVER PAN/CVV.
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';

export interface TenantPaymentCard {
  id: string;
  tenantId: string;
  provider: string;
  authorizationCode: string;
  cardSignature: string | null;
  customerEmail: string;
  customerCode: string | null;
  cardBrand: string;
  cardType: string | null;
  last4: string;
  bin: string | null;
  expMonth: string;
  expYear: string;
  bank: string | null;
  countryCode: string | null;
  accountName: string | null;
  reusable: boolean;
  isDefault: boolean;
  isActive: boolean;
  lastChargedAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
  consecutiveFailures: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CardChargeAttempt {
  id: string;
  tenantId: string;
  subscriptionInvoiceId: string | null;
  cardId: string | null;
  provider: string;
  reference: string;
  chargeType: 'CHECKOUT' | 'SAVED_CARD_MANUAL' | 'AUTO_RENEWAL' | 'CARD_VERIFICATION';
  amount: number;
  currency: string;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  gatewayResponse: string | null;
  errorMessage: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SaveCardInput {
  tenantId: string;
  provider?: string;
  authorizationCode: string;
  cardSignature?: string | null;
  customerEmail: string;
  customerCode?: string | null;
  cardBrand: string;
  cardType?: string | null;
  last4: string;
  bin?: string | null;
  expMonth: string;
  expYear: string;
  bank?: string | null;
  countryCode?: string | null;
  accountName?: string | null;
  reusable?: boolean;
  setAsDefault?: boolean;
}

export class TenantCardModel {
  private static mapCard(row: any): TenantPaymentCard {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      provider: row.provider || 'PAYSTACK',
      authorizationCode: row.authorization_code,
      cardSignature: row.card_signature || null,
      customerEmail: row.customer_email,
      customerCode: row.customer_code || null,
      cardBrand: row.card_brand || 'card',
      cardType: row.card_type || null,
      last4: row.last4,
      bin: row.bin || null,
      expMonth: row.exp_month,
      expYear: row.exp_year,
      bank: row.bank || null,
      countryCode: row.country_code || null,
      accountName: row.account_name || null,
      reusable: row.reusable !== false,
      isDefault: Boolean(row.is_default),
      isActive: row.is_active !== false,
      lastChargedAt: row.last_charged_at ? new Date(row.last_charged_at) : null,
      lastError: row.last_error || null,
      lastErrorAt: row.last_error_at ? new Date(row.last_error_at) : null,
      consecutiveFailures: parseInt(row.consecutive_failures || '0', 10) || 0,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private static mapAttempt(row: any): CardChargeAttempt {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      subscriptionInvoiceId: row.subscription_invoice_id || null,
      cardId: row.card_id || null,
      provider: row.provider || 'PAYSTACK',
      reference: row.reference,
      chargeType: row.charge_type,
      amount: parseFloat(row.amount || '0'),
      currency: row.currency || 'KES',
      status: row.status,
      gatewayResponse: row.gateway_response || null,
      errorMessage: row.error_message || null,
      cardBrand: row.card_brand || null,
      cardLast4: row.card_last4 || null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * List all active saved cards for a tenant (default card first)
   */
  static async listActiveByTenant(tenantId: string, client?: PoolClient): Promise<TenantPaymentCard[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM tenant_payment_cards
       WHERE tenant_id = $1 AND is_active = TRUE
       ORDER BY is_default DESC, created_at DESC`,
      [tenantId]
    );
    return res.rows.map((r: any) => this.mapCard(r));
  }

  /**
   * Find a specific active saved card owned by a tenant
   */
  static async findByIdForTenant(
    cardId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<TenantPaymentCard | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM tenant_payment_cards
       WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
       LIMIT 1`,
      [cardId, tenantId]
    );
    return res.rows[0] ? this.mapCard(res.rows[0]) : null;
  }

  /**
   * Find the default (or most recently added) active reusable card for a tenant
   */
  static async findDefaultForTenant(tenantId: string, client?: PoolClient): Promise<TenantPaymentCard | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM tenant_payment_cards
       WHERE tenant_id = $1 AND is_active = TRUE AND reusable = TRUE
       ORDER BY is_default DESC, created_at DESC
       LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] ? this.mapCard(res.rows[0]) : null;
  }

  /**
   * Save or update a Paystack tokenized card for a tenant.
   * Deduplicates by card_signature or authorization_code so re-adding the same card
   * refreshes its authorization_code cleanly instead of creating duplicates.
   */
  static async upsertCardTx(input: SaveCardInput): Promise<TenantPaymentCard> {
    return withTransaction(async (client) => {
      const existingCountRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM tenant_payment_cards WHERE tenant_id = $1 AND is_active = TRUE`,
        [input.tenantId]
      );
      const hasAnyActive = (existingCountRes.rows[0]?.cnt || 0) > 0;
      const shouldBeDefault = Boolean(input.setAsDefault) || !hasAnyActive;

      // Look for existing active card matching same authorization_code OR same Paystack signature
      const matchRes = await client.query(
        `SELECT * FROM tenant_payment_cards
         WHERE tenant_id = $1
           AND is_active = TRUE
           AND (
             authorization_code = $2
             OR ($3::text IS NOT NULL AND $3::text <> '' AND card_signature = $3)
           )
         ORDER BY is_default DESC, created_at DESC
         LIMIT 1`,
        [input.tenantId, input.authorizationCode, input.cardSignature || null]
      );
      const existing = matchRes.rows[0];

      if (shouldBeDefault) {
        await client.query(
          `UPDATE tenant_payment_cards
           SET is_default = FALSE, updated_at = NOW()
           WHERE tenant_id = $1 AND is_active = TRUE AND is_default = TRUE`,
          [input.tenantId]
        );
      }

      if (existing) {
        const updRes = await client.query(
          `UPDATE tenant_payment_cards
           SET authorization_code = $1,
               card_signature = COALESCE($2, card_signature),
               customer_email = $3,
               customer_code = COALESCE($4, customer_code),
               card_brand = $5,
               card_type = COALESCE($6, card_type),
               last4 = $7,
               bin = COALESCE($8, bin),
               exp_month = $9,
               exp_year = $10,
               bank = COALESCE($11, bank),
               country_code = COALESCE($12, country_code),
               account_name = COALESCE($13, account_name),
               reusable = $14,
               is_default = CASE WHEN $15 THEN TRUE ELSE is_default END,
               last_error = NULL,
               last_error_at = NULL,
               consecutive_failures = 0,
               updated_at = NOW()
           WHERE id = $16
           RETURNING *`,
          [
            input.authorizationCode,
            input.cardSignature || null,
            input.customerEmail,
            input.customerCode || null,
            input.cardBrand,
            input.cardType || null,
            input.last4,
            input.bin || null,
            input.expMonth,
            input.expYear,
            input.bank || null,
            input.countryCode || null,
            input.accountName || null,
            input.reusable !== false,
            shouldBeDefault,
            existing.id,
          ]
        );
        return this.mapCard(updRes.rows[0]);
      }

      const insRes = await client.query(
        `INSERT INTO tenant_payment_cards (
           id, tenant_id, provider, authorization_code, card_signature,
           customer_email, customer_code, card_brand, card_type, last4,
           bin, exp_month, exp_year, bank, country_code, account_name,
           reusable, is_default, is_active, created_at, updated_at
         ) VALUES (
           gen_random_uuid()::text, $1, $2, $3, $4,
           $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14, $15,
           $16, $17, TRUE, NOW(), NOW()
         )
         RETURNING *`,
        [
          input.tenantId,
          input.provider || 'PAYSTACK',
          input.authorizationCode,
          input.cardSignature || null,
          input.customerEmail,
          input.customerCode || null,
          input.cardBrand,
          input.cardType || null,
          input.last4,
          input.bin || null,
          input.expMonth,
          input.expYear,
          input.bank || null,
          input.countryCode || null,
          input.accountName || null,
          input.reusable !== false,
          shouldBeDefault,
        ]
      );

      return this.mapCard(insRes.rows[0]);
    });
  }

  /**
   * Set a specific saved card as the tenant's default billing card
   */
  static async setDefaultCardTx(cardId: string, tenantId: string): Promise<TenantPaymentCard | null> {
    return withTransaction(async (client) => {
      const targetRes = await client.query(
        `SELECT * FROM tenant_payment_cards
         WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
         LIMIT 1`,
        [cardId, tenantId]
      );
      if (!targetRes.rows[0]) return null;

      await client.query(
        `UPDATE tenant_payment_cards
         SET is_default = FALSE, updated_at = NOW()
         WHERE tenant_id = $1 AND is_active = TRUE`,
        [tenantId]
      );

      const updRes = await client.query(
        `UPDATE tenant_payment_cards
         SET is_default = TRUE, updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2
         RETURNING *`,
        [cardId, tenantId]
      );
      return updRes.rows[0] ? this.mapCard(updRes.rows[0]) : null;
    });
  }

  /**
   * Soft-delete a saved card; if it was the default card, promote the next most recent active card
   */
  static async removeCardTx(cardId: string, tenantId: string): Promise<TenantPaymentCard | null> {
    return withTransaction(async (client) => {
      const targetRes = await client.query(
        `UPDATE tenant_payment_cards
         SET is_active = FALSE, is_default = FALSE, updated_at = NOW()
         WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE
         RETURNING *`,
        [cardId, tenantId]
      );
      const removed = targetRes.rows[0];
      if (!removed) return null;

      // Ensure another active card becomes default if none is currently default
      const defCheck = await client.query(
        `SELECT id FROM tenant_payment_cards WHERE tenant_id = $1 AND is_active = TRUE AND is_default = TRUE LIMIT 1`,
        [tenantId]
      );
      if (defCheck.rows.length === 0) {
        await client.query(
          `UPDATE tenant_payment_cards
           SET is_default = TRUE, updated_at = NOW()
           WHERE id = (
             SELECT id FROM tenant_payment_cards
             WHERE tenant_id = $1 AND is_active = TRUE
             ORDER BY created_at DESC
             LIMIT 1
           )`,
          [tenantId]
        );
      }

      return this.mapCard(removed);
    });
  }

  /**
   * Mark a card charge succeeded (clears previous failure metadata)
   */
  static async markCardChargeSuccess(cardId: string, tenantId: string): Promise<void> {
    await query(
      `UPDATE tenant_payment_cards
       SET last_charged_at = NOW(),
           last_error = NULL,
           last_error_at = NULL,
           consecutive_failures = 0,
           updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      [cardId, tenantId]
    );
  }

  /**
   * Record a card failure reason on the card itself
   */
  static async markCardChargeFailure(cardId: string, tenantId: string, errorMessage: string): Promise<void> {
    await query(
      `UPDATE tenant_payment_cards
       SET last_error = $1,
           last_error_at = NOW(),
           consecutive_failures = consecutive_failures + 1,
           updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3`,
      [errorMessage.slice(0, 500), cardId, tenantId]
    );
  }

  /**
   * Upsert a card charge attempt in the audit/error history table
   */
  static async recordChargeAttempt(params: {
    tenantId: string;
    subscriptionInvoiceId?: string | null;
    cardId?: string | null;
    provider?: string;
    reference: string;
    chargeType: 'CHECKOUT' | 'SAVED_CARD_MANUAL' | 'AUTO_RENEWAL' | 'CARD_VERIFICATION';
    amount: number;
    currency: string;
    status: 'PENDING' | 'SUCCESS' | 'FAILED';
    gatewayResponse?: string | null;
    errorMessage?: string | null;
    cardBrand?: string | null;
    cardLast4?: string | null;
  }): Promise<CardChargeAttempt> {
    const res = await query(
      `INSERT INTO subscription_card_charge_attempts (
         id, tenant_id, subscription_invoice_id, card_id, provider,
         reference, charge_type, amount, currency, status,
         gateway_response, error_message, card_brand, card_last4,
         created_at, updated_at
       ) VALUES (
         gen_random_uuid()::text, $1, $2, $3, $4,
         $5, $6, $7, $8, $9,
         $10, $11, $12, $13,
         NOW(), NOW()
       )
       ON CONFLICT (reference) DO UPDATE SET
         card_id = COALESCE(EXCLUDED.card_id, subscription_card_charge_attempts.card_id),
         status = EXCLUDED.status,
         gateway_response = COALESCE(EXCLUDED.gateway_response, subscription_card_charge_attempts.gateway_response),
         error_message = EXCLUDED.error_message,
         card_brand = COALESCE(EXCLUDED.card_brand, subscription_card_charge_attempts.card_brand),
         card_last4 = COALESCE(EXCLUDED.card_last4, subscription_card_charge_attempts.card_last4),
         updated_at = NOW()
       RETURNING *`,
      [
        params.tenantId,
        params.subscriptionInvoiceId || null,
        params.cardId || null,
        params.provider || 'PAYSTACK',
        params.reference,
        params.chargeType,
        params.amount,
        params.currency || 'KES',
        params.status,
        params.gatewayResponse || null,
        params.errorMessage || null,
        params.cardBrand || null,
        params.cardLast4 || null,
      ]
    );
    return this.mapAttempt(res.rows[0]);
  }

  /**
   * List recent card charge attempts for a tenant (for error transparency & history)
   */
  static async listRecentAttemptsByTenant(tenantId: string, limit = 8): Promise<CardChargeAttempt[]> {
    const res = await query(
      `SELECT * FROM subscription_card_charge_attempts
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [tenantId, Math.max(1, Math.min(limit, 50))]
    );
    return res.rows.map((r: any) => this.mapAttempt(r));
  }

  /**
   * Find latest failed charge attempt for a tenant
   */
  static async findLatestFailedAttempt(tenantId: string): Promise<CardChargeAttempt | null> {
    const res = await query(
      `SELECT * FROM subscription_card_charge_attempts
       WHERE tenant_id = $1 AND status = 'FAILED'
       ORDER BY created_at DESC
       LIMIT 1`,
      [tenantId]
    );
    return res.rows[0] ? this.mapAttempt(res.rows[0]) : null;
  }

  /**
   * Look up a charge attempt by reference (used by webhook/callback)
   */
  static async findAttemptByReference(reference: string): Promise<CardChargeAttempt | null> {
    const res = await query(
      `SELECT * FROM subscription_card_charge_attempts WHERE reference = $1 LIMIT 1`,
      [reference]
    );
    return res.rows[0] ? this.mapAttempt(res.rows[0]) : null;
  }
}

export default TenantCardModel;
