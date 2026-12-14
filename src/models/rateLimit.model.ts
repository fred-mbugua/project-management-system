// ══════════════════════════════════════════════════════════════════════
// Rate Limit Buckets Model (fixed-window counters, shared by all instances)
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';

export class RateLimitModel {
  /** Count one hit in the bucket, starting a new window when the previous one expired. */
  static async hit(key: string, windowSeconds: number): Promise<{ count: number; retryAfterSeconds: number }> {
    const res = await query(
      `INSERT INTO rate_limit_buckets (key, count, reset_at)
       VALUES ($1, 1, NOW() + ($2::int * INTERVAL '1 second'))
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN rate_limit_buckets.reset_at <= NOW() THEN 1 ELSE rate_limit_buckets.count + 1 END,
         reset_at = CASE WHEN rate_limit_buckets.reset_at <= NOW() THEN EXCLUDED.reset_at ELSE rate_limit_buckets.reset_at END
       RETURNING count, GREATEST(0, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW()))))::int AS retry_after`,
      [key, windowSeconds]
    );
    const row = res.rows[0];
    return { count: Number(row.count), retryAfterSeconds: Number(row.retry_after) || windowSeconds };
  }

  static async reset(key: string): Promise<void> {
    await query(`DELETE FROM rate_limit_buckets WHERE key = $1`, [key]);
  }
}

export default RateLimitModel;
