// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration:
//  1. Platform WhatsApp Webhook URL token, encrypted Verify Token,
//     optional encrypted Meta App Secret, and verification telemetry
//  2. Per-Tenant Custom WhatsApp Webhook URL token, encrypted Verify Token,
//     optional encrypted Meta App Secret, and verification telemetry
//  3. Delivery status tracking on notification_usage_logs
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';
import { encryptSecret, generateSecureToken } from '../utils/crypto';

export function buildInitialVerifyToken(scope: 'platform' | 'tenant'): string {
  const prefix = scope === 'platform' ? 'wa_plat_' : 'wa_tnt_';
  return `${prefix}${generateSecureToken(24)}`;
}

export async function runWhatsappWebhooksMigration(): Promise<void> {
  // 1. Platform-level WhatsApp Webhook columns
  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS platform_whatsapp_webhook_token VARCHAR(128),
      ADD COLUMN IF NOT EXISTS platform_whatsapp_verify_token_enc TEXT,
      ADD COLUMN IF NOT EXISTS platform_whatsapp_app_secret_enc TEXT,
      ADD COLUMN IF NOT EXISTS platform_whatsapp_webhook_verified_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS platform_whatsapp_webhook_last_event_at TIMESTAMPTZ
  `);

  // Ensure default platform settings row exists
  await query(`
    INSERT INTO platform_payment_settings (id, updated_at)
    VALUES ('default', NOW())
    ON CONFLICT (id) DO NOTHING
  `);

  // Backfill platform webhook URL token & encrypted verify token if missing
  const platRes = await query(
    `SELECT platform_whatsapp_webhook_token, platform_whatsapp_verify_token_enc
     FROM platform_payment_settings
     WHERE id = 'default'
     LIMIT 1`
  );
  const platRow = platRes.rows[0];
  if (platRow) {
    const nextUrlToken =
      platRow.platform_whatsapp_webhook_token && String(platRow.platform_whatsapp_webhook_token).trim()
        ? String(platRow.platform_whatsapp_webhook_token).trim()
        : generateSecureToken(24);
    const nextVerifyTokenEnc =
      platRow.platform_whatsapp_verify_token_enc && String(platRow.platform_whatsapp_verify_token_enc).trim()
        ? String(platRow.platform_whatsapp_verify_token_enc).trim()
        : encryptSecret(buildInitialVerifyToken('platform'));

    if (
      nextUrlToken !== platRow.platform_whatsapp_webhook_token ||
      nextVerifyTokenEnc !== platRow.platform_whatsapp_verify_token_enc
    ) {
      await query(
        `UPDATE platform_payment_settings
         SET platform_whatsapp_webhook_token = $1,
             platform_whatsapp_verify_token_enc = $2,
             updated_at = NOW()
         WHERE id = 'default'`,
        [nextUrlToken, nextVerifyTokenEnc]
      );
    }
  }

  // 2. Tenant-level Custom WhatsApp Webhook columns
  await query(`
    ALTER TABLE tenants
      ADD COLUMN IF NOT EXISTS whatsapp_webhook_token VARCHAR(128),
      ADD COLUMN IF NOT EXISTS whatsapp_verify_token_enc TEXT,
      ADD COLUMN IF NOT EXISTS whatsapp_app_secret_enc TEXT,
      ADD COLUMN IF NOT EXISTS whatsapp_webhook_verified_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS whatsapp_webhook_last_event_at TIMESTAMPTZ
  `);

  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_whatsapp_webhook_token
    ON tenants (whatsapp_webhook_token)
    WHERE whatsapp_webhook_token IS NOT NULL
  `);

  // Backfill unique webhook URL token & encrypted verify token for every existing tenant
  const tenantsRes = await query(
    `SELECT id, whatsapp_webhook_token, whatsapp_verify_token_enc
     FROM tenants
     WHERE whatsapp_webhook_token IS NULL
        OR trim(whatsapp_webhook_token) = ''
        OR whatsapp_verify_token_enc IS NULL
        OR trim(whatsapp_verify_token_enc) = ''`
  );

  for (const row of tenantsRes.rows) {
    const urlToken =
      row.whatsapp_webhook_token && String(row.whatsapp_webhook_token).trim()
        ? String(row.whatsapp_webhook_token).trim()
        : generateSecureToken(24);
    const verifyTokenEnc =
      row.whatsapp_verify_token_enc && String(row.whatsapp_verify_token_enc).trim()
        ? String(row.whatsapp_verify_token_enc).trim()
        : encryptSecret(buildInitialVerifyToken('tenant'));

    await query(
      `UPDATE tenants
       SET whatsapp_webhook_token = $1,
           whatsapp_verify_token_enc = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [urlToken, verifyTokenEnc, row.id]
    );
  }

  // 3. Delivery status tracking on notification_usage_logs
  await query(`
    ALTER TABLE notification_usage_logs
      ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS delivery_updated_at TIMESTAMPTZ
  `);

  await query(`
    CREATE INDEX IF NOT EXISTS idx_notif_usage_provider_msg_id
    ON notification_usage_logs (provider_message_id)
    WHERE provider_message_id IS NOT NULL
  `);
}

if (require.main === module) {
  runWhatsappWebhooksMigration()
    .then(async () => {
      console.log('WhatsApp Webhooks migration completed successfully.');
      if (pool && pool.end) await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('WhatsApp Webhooks migration failed:', err);
      if (pool && pool.end) await pool.end();
      process.exit(1);
    });
}
