// ══════════════════════════════════════════════════════════════════════
// Migration: Platform M-Pesa C2B Environment & Shortcode Type Overrides
// ══════════════════════════════════════════════════════════════════════

import { query, pool } from '../config/database';

export async function runPlatformC2bExtraMigration() {
  await query(`
    ALTER TABLE platform_payment_settings
      ADD COLUMN IF NOT EXISTS mpesa_c2b_environment VARCHAR(20) DEFAULT '',
      ADD COLUMN IF NOT EXISTS mpesa_c2b_shortcode_type VARCHAR(20) DEFAULT ''
  `);
  console.log('✅ Platform C2B environment & shortcode type columns ready.');
}

if (require.main === module) {
  runPlatformC2bExtraMigration()
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('❌ Migration failed:', err);
      await pool.end();
      process.exit(1);
    });
}
