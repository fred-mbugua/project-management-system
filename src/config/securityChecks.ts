// ══════════════════════════════════════════════════════════════════════
// Startup Security Configuration Checks
// Flags secrets that are missing, short, or copied from .env.example /
// code defaults (those values are public in the repository).
// Set STRICT_SECURITY_CHECKS=true to refuse to boot instead of warning.
// ══════════════════════════════════════════════════════════════════════

import logger from '../utils/logger';

const secLogger = logger.child('SecurityChecks');

const KNOWN_PUBLIC_VALUES = new Set([
  'pm-erp-super-secret-session-key-change-in-production-2026',
  'pm-erp-jwt-secret-key-change-in-production-2026',
  'pm-erp-aes-256-encryption-key-change-me',
  'pm-erp-iv-16bytes',
  'default-session-secret-change-me',
  'default-jwt-secret-change-me',
  'default-encryption-key-change-me!!',
  'ChangeMeInProduction123!',
  'Password123!',
]);

interface Finding {
  key: string;
  problem: string;
}

function check(key: string, minLength: number, findings: Finding[]): void {
  const value = (process.env[key] || '').trim();
  if (!value) {
    findings.push({ key, problem: 'is not set (an insecure built-in default is used)' });
  } else if (KNOWN_PUBLIC_VALUES.has(value)) {
    findings.push({ key, problem: 'uses a value published in the repository; generate a new random secret' });
  } else if (value.length < minLength) {
    findings.push({ key, problem: `is shorter than ${minLength} characters` });
  }
}

export function runSecurityConfigChecks(): Finding[] {
  const findings: Finding[] = [];
  const isProduction = process.env.NODE_ENV === 'production';

  check('SESSION_SECRET', 32, findings);
  check('ENCRYPTION_KEY', 32, findings);

  const superAdminPassword = (process.env.SUPER_ADMIN_PASSWORD || '').trim();
  if (superAdminPassword && KNOWN_PUBLIC_VALUES.has(superAdminPassword)) {
    findings.push({
      key: 'SUPER_ADMIN_PASSWORD',
      problem: 'is a well-known default; change the super admin password in the app and remove it from the environment',
    });
  }

  const appUrl = (process.env.APP_URL || '').trim();
  if (isProduction && appUrl && !appUrl.startsWith('https://')) {
    findings.push({ key: 'APP_URL', problem: 'should use https:// in production' });
  }

  if (!findings.length) return findings;

  const lines = findings.map((f) => `${f.key} ${f.problem}`);
  if (isProduction && process.env.STRICT_SECURITY_CHECKS === 'true') {
    secLogger.fatal('Refusing to start: insecure configuration', { findings: lines });
    throw new Error(`Insecure configuration: ${lines.join('; ')}`);
  }
  (isProduction ? secLogger.error.bind(secLogger) : secLogger.warn.bind(secLogger))(
    'Insecure configuration detected. Rotate these values (see SECURITY notes in .env.example).',
    { findings: lines }
  );
  return findings;
}
