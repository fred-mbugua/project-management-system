// ══════════════════════════════════════════════════════════════════════
// SMS text helpers: GSM-7 / UCS-2 segment counting, phone formatting and
// message sanitising. Pure functions (no I/O) so they are easy to test.
// ══════════════════════════════════════════════════════════════════════

const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXTENDED = '^{}\\[~]|€\f';

const BASIC_SET = new Set(Array.from(GSM7_BASIC));
const EXTENDED_SET = new Set(Array.from(GSM7_EXTENDED));

export type SmsEncoding = 'GSM7' | 'UCS2';

export interface SmsSegmentInfo {
  encoding: SmsEncoding;
  /** Length in encoding units (GSM-7 septets, or UTF-16 code units for UCS-2). */
  units: number;
  segments: number;
  perSegment: number;
}

/** Characters that commonly sneak in from word processors, mapped to GSM-safe equivalents. */
const SMART_REPLACEMENTS: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '…': '...',
  ' ': ' ',
  '•': '-',
};

/** Normalise text for SMS: replace smart punctuation, strip WhatsApp-style bold markers and control chars. */
export function sanitizeSmsText(raw: string): string {
  let text = String(raw ?? '');
  text = text.replace(/[‘’“”–—… •]/g, (ch) => SMART_REPLACEMENTS[ch] || ch);
  text = text.replace(/\*([^*\n]+)\*/g, '$1');
  // eslint-disable-next-line no-control-regex
  text = text.replace(/[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/g, '');
  text = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

export function countSmsSegments(text: string): SmsSegmentInfo {
  const chars = Array.from(String(text ?? ''));
  let units = 0;
  let isGsm = true;
  for (const ch of chars) {
    if (BASIC_SET.has(ch)) units += 1;
    else if (EXTENDED_SET.has(ch)) units += 2;
    else {
      isGsm = false;
      break;
    }
  }

  if (isGsm) {
    const perSegment = units <= 160 ? 160 : 153;
    return { encoding: 'GSM7', units, segments: Math.max(1, Math.ceil(units / perSegment)), perSegment };
  }

  const utf16Units = String(text ?? '').length;
  const perSegment = utf16Units <= 70 ? 70 : 67;
  return { encoding: 'UCS2', units: utf16Units, segments: Math.max(1, Math.ceil(utf16Units / perSegment)), perSegment };
}

/**
 * Normalise to digits-only E.164 (no "+"). Kenyan local formats (07xx / 01xx / 7xx) default to 254.
 * Returns null when the number cannot be a valid mobile number.
 */
export function normalizeSmsPhone(rawPhone: string | null | undefined, defaultCountryCode = '254'): string | null {
  if (!rawPhone) return null;
  let digits = String(rawPhone).trim().replace(/[^0-9+]/g, '');
  if (!digits) return null;

  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0') && digits.length === 10) digits = `${defaultCountryCode}${digits.slice(1)}`;
  else if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) digits = `${defaultCountryCode}${digits}`;

  digits = digits.replace(/[^0-9]/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

export type PhoneFormat = 'E164_PLUS' | 'DIGITS' | 'LOCAL';

export function formatPhoneFor(digits: string, format: PhoneFormat): string {
  if (format === 'E164_PLUS') return `+${digits}`;
  if (format === 'LOCAL' && digits.startsWith('254') && digits.length === 12) return `0${digits.slice(3)}`;
  return digits;
}

/** Mask the middle of a phone number for logs and reports: 2547****5678. */
export function maskPhone(digits: string): string {
  const s = String(digits || '');
  if (s.length <= 6) return s;
  return `${s.slice(0, 4)}${'*'.repeat(Math.max(0, s.length - 8))}${s.slice(-4)}`;
}

/** Cost in whole currency units, rounded to cents. */
export function computeSmsCost(segments: number, unitPrice: number): number {
  return Math.round(Math.max(1, segments) * Math.max(0, unitPrice) * 100) / 100;
}
