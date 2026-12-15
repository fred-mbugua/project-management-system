// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration: Email suppressions (unsubscribes for every email)
// Every email the platform sends carries an unsubscribe link. A recipient
// can stop one kind of email or everything:
//   ALL             every email sent through the platform (any organization)
//   ACCOUNT         platform account & billing emails (subscription reminders, payment confirmations)
//   PROJECT_INVITES invitations to collaborate on a project
//   ORG             every email from one organization (tenant_id): invoices, receipts, reminders
// "Platform updates" (email broadcasts) keep using email_unsubscribes.
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runEmailSuppressionsMigration(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS email_suppressions (
      email VARCHAR(255) NOT NULL,
      scope VARCHAR(20) NOT NULL CHECK (scope IN ('ALL', 'ACCOUNT', 'PROJECT_INVITES', 'ORG')),
      -- The organization for ORG; empty for the other scopes (keeps the primary key simple)
      tenant_id VARCHAR(64) NOT NULL DEFAULT '',
      source VARCHAR(30) NOT NULL DEFAULT 'LINK',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (email, scope, tenant_id),
      CHECK (email = lower(email)),
      CHECK ((scope = 'ORG') = (tenant_id <> ''))
    )
  `);
}

if (require.main === module) {
  runEmailSuppressionsMigration()
    .then(async () => {
      console.log('✅ Email suppressions migration complete');
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ Email suppressions migration failed', err);
      await pool.end();
      process.exit(1);
    });
}

export default runEmailSuppressionsMigration;
