// ══════════════════════════════════════════════════════════════════════
// Rotate ENCRYPTION_KEY: re-encrypt every stored secret envelope
//
// Finds every value containing an "enc:v1:" envelope in any text/varchar/json/jsonb
// column of the public schema, decrypts it with the old key and re-encrypts it with
// the new one, in ONE transaction. If any envelope fails to decrypt with the old key,
// nothing is changed.
//
//   ENCRYPTION_KEY_OLD=... ENCRYPTION_KEY_NEW=... ts-node src/scripts/rotate_encryption_key.ts          (dry run)
//   ENCRYPTION_KEY_OLD=... ENCRYPTION_KEY_NEW=... ts-node src/scripts/rotate_encryption_key.ts --apply
//
// After --apply, set ENCRYPTION_KEY to the new key and restart every process at once.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { withTransaction, pool } from '../config/database';

const ENVELOPE = /enc:v1:([0-9a-f]+):([0-9a-f]+):([0-9a-f]+)/g;

function deriveKey(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw.trim(), 'utf8').digest();
}

function decrypt(key: Buffer, ivHex: string, tagHex: string, dataHex: string): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

function encrypt(key: Buffer, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export async function rotateEncryptionKey(oldRaw: string, newRaw: string, apply: boolean): Promise<Array<{ column: string; rows: number; envelopes: number }>> {
  if (!oldRaw.trim() || !newRaw.trim()) throw new Error('ENCRYPTION_KEY_OLD and ENCRYPTION_KEY_NEW are required.');
  if (oldRaw.trim() === newRaw.trim()) throw new Error('The new key equals the old key.');
  if (newRaw.trim().length < 32) throw new Error('The new key must be at least 32 characters.');
  const oldKey = deriveKey(oldRaw);
  const newKey = deriveKey(newRaw);

  return withTransaction(async (client) => {
    const cols = await client.query(
      `SELECT c.table_name, c.column_name, c.data_type, c.udt_name
         FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.data_type IN ('text', 'character varying', 'json', 'jsonb')
        ORDER BY c.table_name, c.column_name`
    );

    const report: Array<{ column: string; rows: number; envelopes: number }> = [];
    for (const col of cols.rows) {
      const table = quoteIdent(col.table_name);
      const column = quoteIdent(col.column_name);
      const rows = await client.query(
        `SELECT ctid::text AS rid, ${column}::text AS val FROM ${table}
          WHERE ${column}::text LIKE '%enc:v1:%' FOR UPDATE`
      );
      if (!rows.rows.length) continue;

      let envelopes = 0;
      for (const row of rows.rows) {
        const updated = String(row.val).replace(ENVELOPE, (_m, iv, tag, data) => {
          const plain = decrypt(oldKey, iv, tag, data); // throws on a wrong key: whole rotation aborts
          const fresh = encrypt(newKey, plain);
          const [, iv2, tag2, data2] = /enc:v1:([0-9a-f]+):([0-9a-f]+):([0-9a-f]+)/.exec(fresh)!;
          if (decrypt(newKey, iv2, tag2, data2) !== plain) throw new Error('Re-encryption self-check failed');
          envelopes++;
          return fresh;
        });
        if (apply) {
          const cast = col.data_type === 'jsonb' ? '::jsonb' : col.data_type === 'json' ? '::json' : '';
          await client.query(`UPDATE ${table} SET ${column} = $1${cast} WHERE ctid = $2::tid`, [updated, row.rid]);
        }
      }
      report.push({ column: `${col.table_name}.${col.column_name}`, rows: rows.rows.length, envelopes });
    }

    if (!apply) {
      // Dry run: everything decrypted with the old key; roll back the row locks.
      throw Object.assign(new Error('DRY_RUN_OK'), { report });
    }
    return report;
  }).catch((err: any) => {
    if (err && err.message === 'DRY_RUN_OK') return err.report;
    throw err;
  });
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  rotateEncryptionKey(process.env.ENCRYPTION_KEY_OLD || '', process.env.ENCRYPTION_KEY_NEW || '', apply)
    .then((report) => {
      const total = report.reduce((n, r) => n + r.envelopes, 0);
      for (const r of report) console.log(`${r.column}: ${r.envelopes} secret(s) in ${r.rows} row(s)`);
      console.log(`${apply ? 'Re-encrypted' : 'Dry run OK, would re-encrypt'} ${total} secret(s). ${apply ? '' : 'Nothing was changed.'}`);
      return pool.end();
    })
    .then(() => process.exit(0))
    .catch(async (e) => {
      console.error('Rotation failed, nothing was changed:', e.message);
      try { await pool.end(); } catch {}
      process.exit(1);
    });
}
