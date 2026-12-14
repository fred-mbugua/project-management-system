// ══════════════════════════════════════════════════════════════════════
// Database Migration: tenant payment options for invoices & quotations
// Adds tenants.payment_options (JSONB list of titled rich-text blocks)
// and carries each tenant's legacy plain-text bank details across as the
// first option. Idempotent: only tenants whose options were never set
// (NULL) are backfilled.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { query, withTransaction, pool } from '../config/database';
import { plainTextToOptionHtml } from '../utils/paymentOptions';
import logger from '../utils/logger';

const migLogger = logger.child('MigratePaymentOptions');

export async function runPaymentOptionsMigration(): Promise<{ backfilled: number }> {
  migLogger.info('Running migration: tenant payment options...');

  await query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_options JSONB`);

  const backfilled = await withTransaction(async (client) => {
    const res = await client.query(
      `SELECT id, bank_details FROM tenants WHERE payment_options IS NULL FOR UPDATE`
    );
    let count = 0;
    for (const row of res.rows) {
      const legacy = String(row.bank_details || '').trim();
      const options = legacy
        ? [{ id: crypto.randomUUID(), title: 'Bank transfer', html: plainTextToOptionHtml(legacy), enabled: true }]
        : [];
      await client.query(`UPDATE tenants SET payment_options = $2::jsonb WHERE id = $1`, [
        row.id,
        JSON.stringify(options),
      ]);
      if (legacy) count += 1;
    }
    return count;
  });

  await query(`ALTER TABLE tenants ALTER COLUMN payment_options SET DEFAULT '[]'::jsonb`);

  migLogger.info('✅ Payment options ready', { backfilled });
  return { backfilled };
}

if (require.main === module) {
  runPaymentOptionsMigration()
    .then((r) => {
      console.log(`Payment options ready; ${r.backfilled} tenant(s) carried legacy bank details across.`);
      return pool.end();
    })
    .then(() => process.exit(0))
    .catch((e) => { console.error('Migration failed:', e.message); process.exit(1); });
}
