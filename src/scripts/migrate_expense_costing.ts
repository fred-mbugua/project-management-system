// ══════════════════════════════════════════════════════════════════════
// Idempotent Migration: Expense costing (types, billing basis, dates, plans)
//
// expenses stays the ledger of dated money entries that accounting sums.
// It gains:
//   expense_type      PURCHASE | SERVICE | RENTAL_HIRE | ASSET_USAGE | OTHER
//   billing_basis     ONE_OFF | PER_HOUR | PER_DAY | PER_WEEK | PER_MONTH | PER_YEAR
//   unit_rate/quantity   amount = unit_rate x quantity for rate-based entries
//   period_start/end  the dates a rate-based entry covers
//   payment_status/paid_date   when the money actually left (expense_date = incurred)
//   include_in_quotation, markup_percent   for pricing client quotations
//   plan_id           set when the entry was accrued from an expense plan
//
// expense_plans holds ongoing rate-based costs (e.g. generator hire at 3,000/day
// from 3 March). The worker accrues one dated expense entry per completed period,
// so cash flow and VAT land in the right month. A plan's entries are unique per
// period start, so re-running accrual never double-counts.
//
// quotation_cost_sources links a quotation to the expenses/plans it priced, so the
// same cost is not offered for quoting twice.
// ══════════════════════════════════════════════════════════════════════

import dotenv from 'dotenv';
dotenv.config();

import { query, pool } from '../config/database';

export async function runExpenseCostingMigration(): Promise<void> {
  await query(`
    DO $$ BEGIN
      CREATE TYPE expense_type AS ENUM ('PURCHASE', 'SERVICE', 'RENTAL_HIRE', 'ASSET_USAGE', 'OTHER');
    EXCEPTION WHEN duplicate_object THEN null; END $$;
  `);
  await query(`
    DO $$ BEGIN
      CREATE TYPE billing_basis AS ENUM ('ONE_OFF', 'PER_HOUR', 'PER_DAY', 'PER_WEEK', 'PER_MONTH', 'PER_YEAR');
    EXCEPTION WHEN duplicate_object THEN null; END $$;
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS expense_plans (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      tenant_id VARCHAR(64) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      project_id VARCHAR(64) REFERENCES projects(id) ON DELETE SET NULL,
      category expense_category NOT NULL DEFAULT 'MISCELLANEOUS',
      expense_type expense_type NOT NULL DEFAULT 'RENTAL_HIRE',
      billing_basis billing_basis NOT NULL,
      description TEXT NOT NULL,
      -- Gross rate per unit (VAT included when vat_rate > 0)
      unit_rate NUMERIC(14, 2) NOT NULL CHECK (unit_rate >= 0),
      -- Units charged per accrual period for PER_DAY/PER_WEEK (e.g. 2 machines); usually 1
      units NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (units > 0),
      vat_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (vat_rate >= 0 AND vat_rate <= 100),
      start_date DATE NOT NULL,
      end_date DATE,
      -- Last date already accrued into expense entries (NULL = nothing yet)
      accrued_through DATE,
      vendor VARCHAR(255),
      billable BOOLEAN NOT NULL DEFAULT FALSE,
      include_in_quotation BOOLEAN NOT NULL DEFAULT FALSE,
      markup_percent NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (markup_percent >= 0),
      status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ENDED', 'CANCELLED')),
      notes TEXT,
      created_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (billing_basis <> 'ONE_OFF' AND billing_basis <> 'PER_HOUR'),
      CHECK (end_date IS NULL OR end_date >= start_date)
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_expense_plans_tenant ON expense_plans(tenant_id)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_expense_plans_project ON expense_plans(project_id)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_expense_plans_active ON expense_plans(status) WHERE status = 'ACTIVE'`);

  await query(`
    ALTER TABLE expenses
      ADD COLUMN IF NOT EXISTS expense_type expense_type NOT NULL DEFAULT 'OTHER',
      ADD COLUMN IF NOT EXISTS billing_basis billing_basis NOT NULL DEFAULT 'ONE_OFF',
      ADD COLUMN IF NOT EXISTS unit_rate NUMERIC(14, 2),
      ADD COLUMN IF NOT EXISTS quantity NUMERIC(12, 2),
      ADD COLUMN IF NOT EXISTS period_start DATE,
      ADD COLUMN IF NOT EXISTS period_end DATE,
      ADD COLUMN IF NOT EXISTS payment_status VARCHAR(10) NOT NULL DEFAULT 'PAID',
      ADD COLUMN IF NOT EXISTS paid_date DATE,
      ADD COLUMN IF NOT EXISTS include_in_quotation BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS markup_percent NUMERIC(6, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS plan_id VARCHAR(64) REFERENCES expense_plans(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS created_by_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL
  `);
  await query(`
    DO $$ BEGIN
      ALTER TABLE expenses ADD CONSTRAINT chk_expenses_payment_status CHECK (payment_status IN ('PAID', 'UNPAID'));
    EXCEPTION WHEN duplicate_object THEN null; END $$;
  `);
  await query(`
    DO $$ BEGIN
      ALTER TABLE expenses ADD CONSTRAINT chk_expenses_period CHECK (period_end IS NULL OR period_start IS NULL OR period_end >= period_start);
    EXCEPTION WHEN duplicate_object THEN null; END $$;
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(tenant_id, expense_date)`);
  // One accrued entry per plan period: makes accrual safe to re-run.
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_expenses_plan_period
      ON expenses(plan_id, period_start) WHERE plan_id IS NOT NULL
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS quotation_cost_sources (
      id VARCHAR(64) PRIMARY KEY DEFAULT gen_random_uuid()::text,
      quotation_id VARCHAR(64) NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
      expense_id VARCHAR(64) REFERENCES expenses(id) ON DELETE CASCADE,
      plan_id VARCHAR(64) REFERENCES expense_plans(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK ((expense_id IS NULL) <> (plan_id IS NULL))
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_qcs_quotation ON quotation_cost_sources(quotation_id)`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_qcs_expense ON quotation_cost_sources(quotation_id, expense_id) WHERE expense_id IS NOT NULL`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_qcs_plan ON quotation_cost_sources(quotation_id, plan_id) WHERE plan_id IS NOT NULL`);
}

if (require.main === module) {
  runExpenseCostingMigration()
    .then(async () => {
      console.log('✅ Expense costing migration complete');
      await pool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ Expense costing migration failed', err);
      await pool.end();
      process.exit(1);
    });
}

export default runExpenseCostingMigration;
