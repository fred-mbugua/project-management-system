// ══════════════════════════════════════════════════════════════════════
// Database Migration: project collaboration
//  - project_members.access_role: MEMBER (collaborator) or CLIENT (comment-only)
//  - project_invites: email invitations with a shareable, revocable link
//  - project_activity: per-project invite history & participation log
//  - project_client_feedback: client notes, milestone notes, change proposals
// Idempotent: safe to run on every deploy.
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';
import logger from '../utils/logger';

const migLogger = logger.child('MigrateProjectCollaboration');

export async function runProjectCollaborationMigration(): Promise<void> {
  migLogger.info('Running migration: project collaboration (invites, clients, activity)...');

  await query(`ALTER TABLE project_members ADD COLUMN IF NOT EXISTS access_role VARCHAR(20) NOT NULL DEFAULT 'MEMBER'`);
  await query(`ALTER TABLE project_members ADD COLUMN IF NOT EXISTS added_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL`);
  await query(`ALTER TABLE project_members ADD COLUMN IF NOT EXISTS invite_id VARCHAR(64)`);
  await query(`ALTER TABLE project_members ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ`);
  await query(`CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members (user_id)`);

  await query(`
    CREATE TABLE IF NOT EXISTS project_invites (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id VARCHAR(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      email VARCHAR(255) NOT NULL,
      invited_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      access_role VARCHAR(20) NOT NULL DEFAULT 'MEMBER',
      role_in_project VARCHAR(100),
      message TEXT,
      token_hash CHAR(64) NOT NULL UNIQUE,
      token_enc TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      invited_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      send_count INT NOT NULL DEFAULT 0,
      last_sent_at TIMESTAMPTZ,
      accepted_at TIMESTAMPTZ,
      accepted_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      declined_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      revoked_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // One live invite per person per project
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_project_invites_pending ON project_invites (project_id, LOWER(email)) WHERE status = 'PENDING'`);
  await query(`CREATE INDEX IF NOT EXISTS idx_project_invites_project ON project_invites (project_id, created_at DESC)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_project_invites_email_pending ON project_invites (LOWER(email)) WHERE status = 'PENDING'`);

  await query(`
    CREATE TABLE IF NOT EXISTS project_activity (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id VARCHAR(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      actor_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      actor_name VARCHAR(255),
      event_type VARCHAR(40) NOT NULL,
      subject_email VARCHAR(255),
      subject_user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      description TEXT NOT NULL,
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_project_activity_project ON project_activity (project_id, created_at DESC)`);

  await query(`
    CREATE TABLE IF NOT EXISTS project_client_feedback (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id VARCHAR(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id VARCHAR(64) REFERENCES tasks(id) ON DELETE CASCADE,
      author_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      kind VARCHAR(20) NOT NULL DEFAULT 'NOTE',
      title VARCHAR(255),
      body TEXT NOT NULL,
      status VARCHAR(20),
      response TEXT,
      responded_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      responded_at TIMESTAMPTZ,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_project_client_feedback_project ON project_client_feedback (project_id, created_at DESC)`);

  migLogger.info('✅ Project collaboration tables ready');
}

if (require.main === module) {
  runProjectCollaborationMigration()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((e) => {
      console.error('Migration failed:', e.message);
      process.exit(1);
    });
}
