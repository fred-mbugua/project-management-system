// ══════════════════════════════════════════════════════════════════════
// Data Migration: encrypt tenant + platform payment credentials at rest
// Encrypts legacy plaintext Daraja / C2B / card / PayPal / Google secrets
// with AES-256-GCM.
// Idempotent: values already in the enc:v1: envelope are left untouched.
// Each value is round-trip verified before anything is written; any
// failure rolls back the whole transaction.
// ══════════════════════════════════════════════════════════════════════

import { withTransaction, pool } from '../config/database';
import { encryptSecret, decryptSecret } from '../utils/crypto';
import { ENCRYPTED_TENANT_CREDENTIAL_COLUMNS } from '../models/tenant.model';
import { ENCRYPTED_PLATFORM_CREDENTIAL_COLUMNS } from '../models/platformSettings.model';
import logger from '../utils/logger';

const migLogger = logger.child('MigrateEncryptCredentials');

/** Values that are markers, not secrets, and must stay readable as-is. */
const SENTINELS = new Set(['__EMPTY__']);

async function encryptTable(
  client: any,
  table: 'tenants' | 'platform_payment_settings',
  columns: readonly string[]
): Promise<{ rows: number; values: number }> {
  const res = await client.query(`SELECT id, ${columns.join(', ')} FROM ${table} FOR UPDATE`);
  let rows = 0;
  let values = 0;

  for (const row of res.rows) {
    const updates: Record<string, string> = {};
    for (const col of columns) {
      const raw = row[col];
      if (raw === null || raw === undefined) continue;
      const value = String(raw).trim();
      if (!value || value.startsWith('enc:v1:') || SENTINELS.has(value)) continue;
      const encrypted = encryptSecret(value);
      if (!encrypted || decryptSecret(encrypted) !== value) {
        throw new Error(`Round-trip verification failed for ${table} ${row.id} column ${col}; nothing was written.`);
      }
      updates[col] = encrypted;
    }
    const keys = Object.keys(updates);
    if (keys.length === 0) continue;
    const setSql = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
    await client.query(`UPDATE ${table} SET ${setSql} WHERE id = $1`, [row.id, ...keys.map((k) => updates[k])]);
    rows += 1;
    values += keys.length;
  }
  return { rows, values };
}

export async function runEncryptTenantCredentialsMigration(): Promise<{ tenants: number; platformRows: number; values: number }> {
  if (!process.env.ENCRYPTION_KEY) {
    throw new Error('ENCRYPTION_KEY must be set before encrypting credentials.');
  }

  return withTransaction(async (client) => {
    const t = await encryptTable(client, 'tenants', ENCRYPTED_TENANT_CREDENTIAL_COLUMNS);
    const p = await encryptTable(client, 'platform_payment_settings', ENCRYPTED_PLATFORM_CREDENTIAL_COLUMNS);
    const result = { tenants: t.rows, platformRows: p.rows, values: t.values + p.values };
    migLogger.info('✅ Payment credentials encrypted at rest', result);
    return result;
  });
}

if (require.main === module) {
  runEncryptTenantCredentialsMigration()
    .then((r) => {
      console.log(`Encrypted ${r.values} value(s): ${r.tenants} tenant(s), ${r.platformRows} platform settings row(s).`);
      return pool.end();
    })
    .then(() => process.exit(0))
    .catch((e) => { console.error('Migration failed:', e.message); process.exit(1); });
}
