// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration: Task Gantt Scheduling Columns
// Adds start_date, progress_pct, and depends_on_task_id to tasks table
// ══════════════════════════════════════════════════════════════════════

import { pool } from '../config/database';

export async function runTaskGanttMigration(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE tasks
        ADD COLUMN IF NOT EXISTS start_date TIMESTAMP WITH TIME ZONE NULL,
        ADD COLUMN IF NOT EXISTS progress_pct SMALLINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS depends_on_task_id VARCHAR(255) NULL
    `);

    // Add check constraint on progress_pct (0..100) idempotently
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_tasks_progress_pct'
        ) THEN
          ALTER TABLE tasks
            ADD CONSTRAINT chk_tasks_progress_pct CHECK (progress_pct >= 0 AND progress_pct <= 100);
        END IF;
      END $$;
    `);

    // Add self-referencing FK for predecessor task idempotently
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'fk_tasks_depends_on_task'
        ) THEN
          ALTER TABLE tasks
            ADD CONSTRAINT fk_tasks_depends_on_task
            FOREIGN KEY (depends_on_task_id) REFERENCES tasks(id) ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    // Prevent trivial self-dependency at DB level
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_tasks_no_self_dependency'
        ) THEN
          ALTER TABLE tasks
            ADD CONSTRAINT chk_tasks_no_self_dependency
            CHECK (depends_on_task_id IS NULL OR depends_on_task_id <> id);
        END IF;
      END $$;
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tasks_project_schedule
        ON tasks (project_id, start_date, due_date)
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tasks_depends_on
        ON tasks (depends_on_task_id)
        WHERE depends_on_task_id IS NOT NULL
    `);

    // Backfill completed tasks to 100% progress
    await client.query(`
      UPDATE tasks
      SET progress_pct = 100
      WHERE status = 'COMPLETED' AND progress_pct = 0
    `);

    await client.query('COMMIT');
    console.log('Task Gantt scheduling migration completed successfully.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  runTaskGanttMigration()
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      await pool.end();
      process.exit(1);
    });
}

