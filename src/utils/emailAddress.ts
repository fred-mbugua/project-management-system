// ══════════════════════════════════════════════════════════════════════
// Email address checks for outbound messaging
// ══════════════════════════════════════════════════════════════════════

/**
 * Conservative single-address check: one @, no whitespace or control characters,
 * no header-breaking characters, a dotted domain, and RFC 5321 length limits.
 */
export function isPlausibleEmail(value: string | null | undefined): boolean {
  const email = String(value ?? '').trim();
  if (!email || email.length > 254) return false;
  if (/[\s<>()[\]\\,;:"\u0000-\u001f\u007f]/.test(email)) return false;
  const at = email.lastIndexOf('@');
  if (at < 1 || at !== email.indexOf('@')) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return false;
  return /^[A-Za-z0-9.-]+$/.test(domain) && !domain.includes('..');
}
