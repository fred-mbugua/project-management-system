// ══════════════════════════════════════════════════════════════════════
// Time-zone aware formatting for messages read anywhere in the world.
// UTC is the fallback whenever the reader's zone is unknown: it is
// unambiguous everywhere, unlike a platform-local zone.
// ══════════════════════════════════════════════════════════════════════

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const BASE_OPTS: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
};

/** e.g. "Wed, 16 Dec 2026, 19:00 UTC" */
export function formatUtc(d: Date): string {
  return `${new Intl.DateTimeFormat('en-GB', { ...BASE_OPTS, timeZone: 'UTC' }).format(d)} UTC`;
}

/**
 * The time in the reader's zone with the UTC equivalent, e.g.
 * "Wed, 16 Dec 2026, 22:00 GMT+3 (Africa/Nairobi) · 19:00 UTC".
 * Without a valid zone, the UTC form alone.
 */
export function formatInZone(d: Date, timeZone?: string | null): string {
  if (!isValidTimeZone(timeZone) || timeZone === 'UTC' || timeZone === 'Etc/UTC') return formatUtc(d);
  const local = new Intl.DateTimeFormat('en-GB', { ...BASE_OPTS, timeZone, timeZoneName: 'short' }).format(d);
  const utc = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }).format(d);
  return `${local} (${timeZone.replace(/_/g, ' ')}) · ${utc} UTC`;
}

/** Token placed in email HTML and resolved per recipient: {{time:2026-12-16T19:00:00.000Z}} */
export function timeToken(d: Date): string {
  return `{{time:${d.toISOString()}}}`;
}

const TIME_TOKEN_RE = /\{\{\s*time:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)\s*\}\}/g;

export function replaceTimeTokens(text: string, timeZone?: string | null, escape: (s: string) => string = (s) => s): string {
  return text.replace(TIME_TOKEN_RE, (_m, iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : escape(formatInZone(d, timeZone));
  });
}
