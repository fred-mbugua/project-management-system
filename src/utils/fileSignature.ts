// ══════════════════════════════════════════════════════════════════════
// File Signature (Magic Byte) Verification
// The browser-supplied mimetype is attacker controlled; this checks the
// actual bytes of an uploaded buffer against what its extension claims.
// ══════════════════════════════════════════════════════════════════════

import path from 'path';

export type DetectedKind =
  | 'pdf'
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'zip'     // zip container: .zip, .docx, .xlsx, .pptx
  | 'ole'     // legacy Office compound file: .doc, .xls
  | 'svg'
  | 'text'    // plain UTF-8 text with no NUL bytes: .txt, .csv, .md ...
  | 'unknown';

const startsWith = (buf: Buffer, bytes: number[], offset = 0): boolean =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

/**
 * True when the buffer reads as text: no NUL bytes and almost no control
 * characters. Encoding-agnostic on purpose, so Excel's Windows-1252 CSVs pass.
 */
export function looksLikeText(buf: Buffer, sampleBytes = 64 * 1024): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, sampleBytes));
  if (sample.length === 0 || sample.includes(0x00)) return false;
  let control = 0;
  for (const b of sample) {
    // Allow tab, LF, FF, CR; count other C0 controls and DEL.
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d) || b === 0x7f) control++;
  }
  return control / sample.length < 0.01;
}

/** Identify a buffer by its leading bytes. */
export function detectFileKind(buf: Buffer): DetectedKind {
  if (!buf || buf.length === 0) return 'unknown';
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return 'gif'; // GIF8
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buf, [0x50, 0x4b, 0x05, 0x06])) return 'zip';
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
  if (looksLikeText(buf)) {
    const head = buf.subarray(0, 2048).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
    if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg';
    return 'text';
  }
  return 'unknown';
}

/** Which detected kinds are acceptable for each file extension. */
const EXTENSION_KINDS: Record<string, DetectedKind[]> = {
  '.pdf': ['pdf'],
  '.png': ['png'],
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.gif': ['gif'],
  '.webp': ['webp'],
  '.svg': ['svg'],
  '.zip': ['zip'],
  '.docx': ['zip'],
  '.xlsx': ['zip'],
  '.pptx': ['zip'],
  '.doc': ['ole'],
  '.xls': ['ole'],
  '.txt': ['text'],
  '.csv': ['text'],
  '.md': ['text'],
};

export type UploadProfile = 'image' | 'document' | 'spreadsheet';

const PROFILE_EXTENSIONS: Record<UploadProfile, string[]> = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.svg'],
  document: [
    '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif',
    '.doc', '.docx', '.xls', '.xlsx', '.txt', '.csv', '.zip',
  ],
  // Data imports: modern Excel and CSV only (no macro-enabled or legacy binary formats).
  spreadsheet: ['.xlsx', '.csv'],
};

export interface SignatureCheckResult {
  ok: boolean;
  kind: DetectedKind;
  extension: string;
  error?: string;
}

/**
 * Verify an uploaded file's real content matches an allowed extension for the profile.
 */
export function verifyFileSignature(
  originalName: string | undefined,
  buffer: Buffer | undefined,
  profile: UploadProfile
): SignatureCheckResult {
  const extension = path.extname(String(originalName || '')).toLowerCase();
  const allowed = PROFILE_EXTENSIONS[profile];

  if (!buffer || buffer.length === 0) {
    return { ok: false, kind: 'unknown', extension, error: 'The uploaded file is empty.' };
  }
  if (!allowed.includes(extension)) {
    return {
      ok: false,
      kind: 'unknown',
      extension,
      error: `Files of type "${extension || 'unknown'}" are not allowed here. Allowed: ${allowed.join(', ')}.`,
    };
  }

  const kind = detectFileKind(buffer);
  const expected = EXTENSION_KINDS[extension] || [];
  if (!expected.includes(kind)) {
    return {
      ok: false,
      kind,
      extension,
      error: `The file content does not match its "${extension}" extension. Please upload a genuine ${extension} file.`,
    };
  }
  return { ok: true, kind, extension };
}
