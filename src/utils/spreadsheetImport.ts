// ══════════════════════════════════════════════════════════════════════
// Safe Spreadsheet Import Reader (CSV / XLSX -> rows of plain strings)
//
// Defences, in order:
//  1. File type: extension must be .csv/.xlsx and the bytes must match
//     (verifyFileSignature). No .xlsm (macros) or legacy .xls.
//  2. Size: the upload limit plus, for XLSX, the unpacked size declared in
//     the zip directory (zip-bomb guard) and a cap on zip entries.
//  3. Parsing: values only. Formulas are never evaluated (cellFormula off),
//     no HTML/styles, and SheetJS stops reading after maxRows.
//  4. Shape: rows are read as arrays, then mapped through a whitelist of
//     known headers into fresh objects, so a header such as "__proto__"
//     or "constructor" can never become an object key.
//  5. Cells: control characters stripped, length capped, and the leading
//     apostrophe our CSV export adds against formula injection removed.
// ══════════════════════════════════════════════════════════════════════

import * as XLSX from 'xlsx';
import { verifyFileSignature } from './fileSignature';
import { extractZipEntries } from './filePreview';

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;
const MAX_UNZIPPED_BYTES = 60 * 1024 * 1024;
/** extractZipEntries stops listing at 200 entries, so reaching that is itself a rejection. */
const MAX_ZIP_ENTRIES = 199;
const MAX_CELL_CHARS = 5000;

export interface ImportColumn {
  key: string;
  header: string;
  /** Extra header spellings accepted (compared after normalisation). */
  aliases?: string[];
  required?: boolean;
  type?: 'text' | 'date' | 'number';
}

export interface ReadResult {
  ok: boolean;
  error?: string;
  /** 2-based spreadsheet row number (as people see it in Excel) for each record. */
  records: Array<{ rowNumber: number; values: Record<string, string> }>;
  unknownHeaders: string[];
  truncated: boolean;
}

/** "Serial No." -> "serialno" */
export function normaliseHeader(h: unknown): string {
  return String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function cleanCell(v: unknown): string {
  let s: string;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return '';
    // SheetJS gives local-midnight dates; read the local calendar day
    s = `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  } else {
    s = String(v);
  }
  s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  // Undo our own export guard: '=SUM(...) was written as text, read it back as text
  if (/^'[=+\-@]/.test(s)) s = s.slice(1);
  return s.slice(0, MAX_CELL_CHARS);
}

/** Excel stores dates as serial numbers when a cell is formatted as a date. */
function excelSerialToIso(n: number): string | null {
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const d = XLSX.SSF.parse_date_code(n);
  if (!d) return null;
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

/** Decode CSV bytes: UTF-8 when valid, otherwise Windows-1252 (Excel's default on Windows). */
export function decodeCsv(buf: Buffer): string {
  const body = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return new TextDecoder('windows-1252').decode(body);
  }
}

function checkZip(buf: Buffer): string | null {
  let entries;
  try {
    entries = extractZipEntries(buf);
  } catch {
    return 'The Excel file could not be read. Save it again as .xlsx and retry.';
  }
  if (entries.length === 0) return 'The Excel file could not be read. Save it again as .xlsx and retry.';
  if (entries.length > MAX_ZIP_ENTRIES) return 'The Excel file has too many parts. Remove extra sheets and try again.';
  // 0xFFFFFFFF marks ZIP64 sizes stored elsewhere: treat as too large
  if (entries.some((e) => e.uncompressedSize === 0xffffffff)) return 'The Excel file is too large once opened. Split it into smaller files.';
  const total = entries.reduce((sum, e) => sum + (e.uncompressedSize || 0), 0);
  if (total > MAX_UNZIPPED_BYTES) return 'The Excel file is too large once opened. Split it into smaller files.';
  if (entries.some((e) => /vbaProject\.bin$/i.test(e.name))) return 'Files with macros are not accepted. Save the workbook as a plain .xlsx.';
  return null;
}

/**
 * Read an uploaded CSV/XLSX into records keyed by column key. The first
 * non-empty row is the header row; blank rows are skipped.
 */
export function readImportFile(originalName: string, buf: Buffer | undefined, columns: ImportColumn[], maxRows = IMPORT_MAX_ROWS): ReadResult {
  const fail = (error: string): ReadResult => ({ ok: false, error, records: [], unknownHeaders: [], truncated: false });
  if (!buf || buf.length === 0) return fail('The file is empty.');
  if (buf.length > IMPORT_MAX_BYTES) return fail('The file is larger than 5 MB. Split it into smaller files.');
  const sig = verifyFileSignature(originalName, buf, 'spreadsheet');
  if (!sig.ok) return fail(sig.error || 'Upload a .csv or .xlsx file.');

  let rows: unknown[][];
  let firstRowOffset = 0;
  try {
    const common = { cellFormula: false, cellHTML: false, cellStyles: false, cellNF: false, bookVBA: false, sheetRows: maxRows + 2, WTF: false } as const;
    let wb: XLSX.WorkBook;
    if (sig.extension === '.csv') {
      wb = XLSX.read(decodeCsv(buf), { ...common, type: 'string', raw: true, dense: true });
    } else {
      const zipError = checkZip(buf);
      if (zipError) return fail(zipError);
      wb = XLSX.read(buf, { ...common, type: 'buffer', cellDates: true, dense: true });
    }
    const sheetName = wb.SheetNames.find((n) => /asset/i.test(n)) || wb.SheetNames[0];
    if (!sheetName) return fail('The file has no sheets.');
    const ws = wb.Sheets[sheetName];
    // Keep blank rows so row numbers in messages match what people see in Excel
    rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true }) as unknown[][];
    firstRowOffset = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0;
  } catch {
    return fail('The file could not be read. Check it is a valid .csv or .xlsx file.');
  }

  const headerIdx = rows.findIndex((r) => Array.isArray(r) && r.some((c) => cleanCell(c) !== ''));
  if (headerIdx === -1) return fail('The file has no header row.');

  // Whitelist mapping: normalised header -> column
  const lookup = new Map<string, ImportColumn>();
  for (const col of columns) {
    for (const h of [col.header, col.key, ...(col.aliases || [])]) lookup.set(normaliseHeader(h), col);
  }
  const headerRow = rows[headerIdx];
  const colAt: Array<ImportColumn | null> = [];
  const unknownHeaders: string[] = [];
  const seen = new Set<string>();
  headerRow.forEach((h, i) => {
    const col = lookup.get(normaliseHeader(h)) || null;
    if (col && seen.has(col.key)) {
      colAt[i] = null; // first occurrence wins
      return;
    }
    if (col) seen.add(col.key);
    else if (cleanCell(h)) unknownHeaders.push(cleanCell(h).slice(0, 60));
    colAt[i] = col;
  });
  const missing = columns.filter((c) => c.required && !seen.has(c.key));
  if (missing.length) {
    return fail(`Missing required column${missing.length > 1 ? 's' : ''}: ${missing.map((c) => c.header).join(', ')}. Download the template to see the expected columns.`);
  }

  const dataRows = rows.slice(headerIdx + 1);
  const truncated = dataRows.length > maxRows;
  const records: ReadResult['records'] = [];
  dataRows.slice(0, maxRows).forEach((row, i) => {
    if (!Array.isArray(row)) return;
    // Fresh object with only whitelisted keys
    const values: Record<string, string> = Object.create(null);
    let any = false;
    colAt.forEach((col, ci) => {
      if (!col) return;
      const raw = row[ci];
      let v = col.type === 'date' && typeof raw === 'number' ? excelSerialToIso(raw) || '' : cleanCell(raw);
      if (col.type === 'number' && typeof raw === 'number') v = String(raw);
      if (v) any = true;
      values[col.key] = v;
    });
    if (any) records.push({ rowNumber: firstRowOffset + headerIdx + i + 2, values: { ...values } });
  });

  return { ok: true, records, unknownHeaders, truncated };
}

/** Accept 2026-03-15, 15/03/2026 (day first, as used in Kenya) and 15-03-2026. */
export function parseFlexibleDate(v: string): string | null | 'invalid' {
  const s = v.trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(s))) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    return 'invalid';
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return 'invalid';
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
