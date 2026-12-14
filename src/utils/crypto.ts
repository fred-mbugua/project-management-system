// ══════════════════════════════════════════════════════════════════════
// Authenticated Secret Encryption Utility (AES-256-GCM)
// Encrypts sensitive integration credentials (SMTP passwords, WhatsApp
// tokens, Google Calendar OAuth tokens) at rest with per-record IVs.
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import logger from './logger';

const cryptoLogger = logger.child('CryptoUtil');
const ENVELOPE_PREFIX = 'enc:v1:';

let ephemeralDevKey: Buffer | null = null;

function resolveEncryptionKey(): Buffer {
  const envKey = (process.env.ENCRYPTION_KEY || '').trim();
  if (envKey) {
    return crypto.createHash('sha256').update(envKey, 'utf8').digest();
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('ENCRYPTION_KEY environment variable is required in production.');
  }

  if (!ephemeralDevKey) {
    cryptoLogger.warn(
      'ENCRYPTION_KEY is not set; generating ephemeral in-memory key for this process (not horizontally scalable).'
    );
    ephemeralDevKey = crypto.randomBytes(32);
  }
  return ephemeralDevKey;
}

/**
 * Encrypt a plaintext secret using AES-256-GCM with a fresh 96-bit IV.
 * Returns null if the input is null/empty.
 */
export function encryptSecret(plaintext: string | null | undefined): string | null {
  if (plaintext === null || plaintext === undefined) return null;
  const trimmed = String(plaintext).trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(ENVELOPE_PREFIX)) {
    return trimmed;
  }

  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENVELOPE_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt an AES-256-GCM envelope produced by encryptSecret().
 * Fails closed (returns null) if authentication tag verification fails.
 */
export function decryptSecret(stored: string | null | undefined): string | null {
  if (stored === null || stored === undefined) return null;
  const value = String(stored).trim();
  if (!value) return null;

  if (!value.startsWith(ENVELOPE_PREFIX)) {
    // Legacy plaintext fallback for rows created prior to envelope encryption
    return value;
  }

  const parts = value.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 3) {
    cryptoLogger.warn('Malformed encrypted secret envelope encountered.');
    return null;
  }

  try {
    const [ivHex, tagHex, dataHex] = parts;
    const key = resolveEncryptionKey();
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(dataHex, 'hex');

    if (iv.length !== 12 || authTag.length !== 16) {
      return null;
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    cryptoLogger.error('Failed to decrypt secret envelope (key mismatch or tampered ciphertext).');
    return null;
  }
}

/**
 * Produce a safe display mask without exposing secret material.
 */
export function maskSecret(secret: string | null | undefined): string {
  const plain = decryptSecret(secret);
  if (!plain) return '';
  if (plain.length <= 4) return '••••';
  return `••••${plain.slice(-4)}`;
}

/**
 * Generate a cryptographically strong random hex token (default 32 bytes = 64 hex chars).
 */
export function generateSecureToken(bytes: number = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}
