// ══════════════════════════════════════════════════════════════════════
// Database Configuration - Native PostgreSQL Client Pool (node-postgres)
// Pure raw PSQL query execution with transaction management
// ══════════════════════════════════════════════════════════════════════

import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import appConfig from './app';
import logger from '../utils/logger';

const dbLogger = logger.child('Database');

// Clean connection URL to strip Prisma-specific query params like ?schema=public if present
export function parseDatabaseUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('schema');
    return parsed.toString();
  } catch {
    return url;
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const PRE_EXECUTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  '57P03', // cannot_connect_now
  '08001', // sqlclient_unable_to_establish_sqlconnection
]);

const TRANSIENT_DISCONNECT_CODES = new Set([
  'ECONNRESET',
  'EPIPE',
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '08006', // connection_failure
  '08003', // connection_does_not_exist
]);

export function isPreExecutionConnectionError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (PRE_EXECUTION_ERROR_CODES.has(code)) return true;
  const msg = String(error.message || '');
  return /connection terminated due to connection timeout|timeout exceeded when trying to connect/i.test(msg);
}

export function isTransientDisconnectError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (TRANSIENT_DISCONNECT_CODES.has(code)) return true;
  const msg = String(error.message || '');
  return /connection terminated unexpectedly|client has encountered a connection error/i.test(msg);
}

export function isReadOnlyQuery(sqlText: string): boolean {
  const stripped = sqlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  if (!/^SELECT\b/i.test(stripped)) return false;
  return !/\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|FOR\s+UPDATE|FOR\s+SHARE)\b/i.test(stripped);
}

export function isRetryableQueryError(error: any, sqlText: string): boolean {
  if (isPreExecutionConnectionError(error)) {
    return true;
  }
  return isTransientDisconnectError(error) && isReadOnlyQuery(sqlText);
}

export const pool = new Pool({
  connectionString: parseDatabaseUrl(appConfig.databaseUrl),
  max: parsePositiveInt(process.env.DB_POOL_MAX, 20), // Maximum number of clients in the pool
  idleTimeoutMillis: parsePositiveInt(process.env.DB_IDLE_TIMEOUT_MS, 30000), // Close idle clients after 30 seconds
  connectionTimeoutMillis: parsePositiveInt(process.env.DB_CONNECTION_TIMEOUT_MS, 15000), // Allow 15s for transient load spikes
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
});

// Handle idle client errors so the server process does not exit unexpectedly
pool.on('error', (err) => {
  dbLogger.error('Unexpected error on idle PostgreSQL client', { error: err.message });
});

/**
 * Execute a parameterized query using a pooled connection.
 * Retries safely on pre-execution connection timeouts (all queries)
 * and transient disconnects (read-only SELECT queries).
 */
export async function query<T extends QueryResultRow = any>(
  text: string,
  params?: any[]
): Promise<QueryResult<T>> {
  const maxRetries = parsePositiveInt(process.env.DB_QUERY_MAX_RETRIES, 2);
  const baseDelayMs = parsePositiveInt(process.env.DB_QUERY_RETRY_DELAY_MS, 300);
  const totalAttempts = maxRetries + 1;
  const snippet = text.replace(/\s+/g, ' ').trim().substring(0, 200);

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    const start = Date.now();
    try {
      const result = await pool.query<T>(text, params);
      const duration = Date.now() - start;
      if (appConfig.nodeEnv === 'development') {
        dbLogger.debug('Executed query', {
          text: snippet.substring(0, 150),
          duration: `${duration}ms`,
          rows: result.rowCount,
        });
      }
      return result;
    } catch (error: any) {
      const canRetry = attempt < totalAttempts && isRetryableQueryError(error, text);
      if (canRetry) {
        const delayMs = baseDelayMs * Math.pow(3, attempt - 1);
        dbLogger.warn('Transient database connection error, retrying query', {
          text: snippet,
          attempt,
          maxAttempts: totalAttempts,
          nextRetryMs: delayMs,
          code: error?.code,
          error: error?.message || String(error),
        });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      dbLogger.error('Database query error', {
        text: snippet,
        attempts: attempt,
        code: error?.code,
        error: error?.message || String(error),
      });
      throw error;
    }
  }

  // Unreachable, satisfies TypeScript control-flow analysis
  throw new Error('Database query failed unexpectedly');
}

/**
 * Acquire a single dedicated client from the connection pool with pre-execution retry.
 * Caller MUST call client.release() when finished.
 */
export async function getClient(): Promise<PoolClient> {
  const maxRetries = parsePositiveInt(process.env.DB_QUERY_MAX_RETRIES, 2);
  const baseDelayMs = parsePositiveInt(process.env.DB_QUERY_RETRY_DELAY_MS, 300);
  const totalAttempts = maxRetries + 1;

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    try {
      return await pool.connect();
    } catch (error: any) {
      if (attempt < totalAttempts && isPreExecutionConnectionError(error)) {
        const delayMs = baseDelayMs * Math.pow(3, attempt - 1);
        dbLogger.warn('Transient pool.connect() timeout, retrying', {
          attempt,
          maxAttempts: totalAttempts,
          nextRetryMs: delayMs,
          error: error?.message || String(error),
        });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    }
  }

  throw new Error('Failed to acquire PostgreSQL client');
}

/**
 * Execute a set of database operations within an isolated transaction.
 * Automatically handles BEGIN, COMMIT, ROLLBACK, and evicts broken clients from the pool.
 */
export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getClient();
  let destroyClient = false;
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error: any) {
    if (isPreExecutionConnectionError(error) || isTransientDisconnectError(error)) {
      destroyClient = true;
    } else {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr: any) {
        destroyClient = true;
        dbLogger.warn('Transaction ROLLBACK failed; destroying client', {
          error: rollbackErr?.message || String(rollbackErr),
        });
      }
    }
    throw error;
  } finally {
    client.release(destroyClient);
  }
}

/**
 * Test connectivity to PostgreSQL server.
 */
export async function testConnection(): Promise<boolean> {
  try {
    const res = await query('SELECT NOW() as current_time');
    dbLogger.info('PostgreSQL connected successfully', { timestamp: res.rows[0].current_time });
    return true;
  } catch (err: any) {
    dbLogger.error('PostgreSQL connection check failed', { error: err.message });
    return false;
  }
}

export default pool;
