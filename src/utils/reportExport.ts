// ══════════════════════════════════════════════════════════════════════
// Report Export Utility - one column spec, three faithful outputs
//   CSV  : UTF-8 BOM, RFC 4180 quoting, plain numbers, formula-injection safe
//   XLSX : typed cells (real numbers & dates) + a Summary sheet
//   PDF  : landscape table with repeated headers, totals and page numbers
// All dates are rendered in the platform timezone (Africa/Nairobi).
// ══════════════════════════════════════════════════════════════════════

import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';

export const REPORT_TZ = 'Africa/Nairobi';

export type ColumnType = 'text' | 'int' | 'money' | 'date' | 'datetime';

export interface ReportColumn<T> {
  header: string;
  type: ColumnType;
  value: (row: T) => string | number | Date | null | undefined;
  /** Relative width in the PDF table (default 1) */
  pdfWidth?: number;
  /** Omit from the PDF (wide tables) */
  pdfHidden?: boolean;
  /** Excel column width in characters */
  xlsxWidth?: number;
}

export interface ReportMeta {
  title: string;
  subtitle?: string;
  /** Label/value pairs describing the filters used */
  filters: Array<[string, string]>;
  /** Label/value pairs with totals (already formatted for display) */
  totals: Array<[string, string]>;
  generatedAt?: Date;
}

// ──────────────────────────────────────────────
// Value formatting
// ──────────────────────────────────────────────

function nairobiParts(d: Date): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: REPORT_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const out: Record<string, string> = {};
  for (const p of parts) out[p.type] = p.value;
  return out;
}

export function formatReportDate(d: Date | null | undefined, withTime = true): string {
  if (!d || isNaN(d.getTime())) return '';
  const p = nairobiParts(d);
  const date = `${p.year}-${p.month}-${p.day}`;
  return withTime ? `${date} ${p.hour}:${p.minute}` : date;
}

/** A Date whose *local* clock reads the Nairobi wall time (SheetJS serialises local time). */
function excelLocalDate(d: Date): Date {
  const p = nairobiParts(d);
  return new Date(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
}

const moneyFmt = new Intl.NumberFormat('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });

export function formatMoney(n: number): string {
  return moneyFmt.format(Math.round(n * 100) / 100);
}

function displayValue<T>(col: ReportColumn<T>, row: T): string {
  const v = col.value(row);
  if (v === null || v === undefined || v === '') return '';
  switch (col.type) {
    case 'money':
      return formatMoney(Number(v));
    case 'int':
      return intFmt.format(Number(v));
    case 'date':
      return v instanceof Date ? formatReportDate(v, false) : String(v);
    case 'datetime':
      return v instanceof Date ? formatReportDate(v, true) : String(v);
    default:
      return String(v);
  }
}

// ──────────────────────────────────────────────
// CSV
// ──────────────────────────────────────────────

function csvCell(value: string, isText: boolean): string {
  let s = value;
  // Neutralise spreadsheet formula injection in free-text fields
  if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function buildCsv<T>(columns: ReportColumn<T>[], rows: T[]): Buffer {
  const lines: string[] = [columns.map((c) => csvCell(c.header, true)).join(',')];
  for (const row of rows) {
    lines.push(
      columns
        .map((c) => {
          const v = c.value(row);
          if (v === null || v === undefined) return '';
          if (c.type === 'money') return (Math.round(Number(v) * 100) / 100).toFixed(2);
          if (c.type === 'int') return String(Math.round(Number(v)));
          if (c.type === 'date' || c.type === 'datetime') {
            return v instanceof Date ? formatReportDate(v, c.type === 'datetime') : csvCell(String(v), true);
          }
          return csvCell(String(v), true);
        })
        .join(',')
    );
  }
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}

// ──────────────────────────────────────────────
// XLSX
// ──────────────────────────────────────────────

export function buildXlsx<T>(columns: ReportColumn<T>[], rows: T[], meta: ReportMeta, sheetName = 'Records'): Buffer {
  const header = columns.map((c) => c.header);
  const data: unknown[][] = rows.map((row) =>
    columns.map((c) => {
      const v = c.value(row);
      if (v === null || v === undefined || v === '') return null;
      if (c.type === 'money') return Math.round(Number(v) * 100) / 100;
      if (c.type === 'int') return Math.round(Number(v));
      if ((c.type === 'date' || c.type === 'datetime') && v instanceof Date) return excelLocalDate(v);
      return String(v);
    })
  );

  const ws = XLSX.utils.aoa_to_sheet([header, ...data], { cellDates: true });
  // Apply number / date formats column by column
  columns.forEach((c, ci) => {
    const fmt = c.type === 'money' ? '#,##0.00' : c.type === 'int' ? '#,##0' : c.type === 'date' ? 'yyyy-mm-dd' : c.type === 'datetime' ? 'yyyy-mm-dd hh:mm' : null;
    if (!fmt) return;
    for (let ri = 1; ri <= data.length; ri++) {
      const cell = ws[XLSX.utils.encode_cell({ r: ri, c: ci })];
      if (cell && (cell.t === 'n' || cell.t === 'd')) cell.z = fmt;
    }
  });
  ws['!cols'] = columns.map((c) => ({ wch: c.xlsxWidth || Math.max(10, Math.min(40, c.header.length + 4)) }));
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(data.length, 1), c: columns.length - 1 } }) };
  ws['!freeze'] = { xSplit: 0, ySplit: 1 };

  const summary: unknown[][] = [
    [meta.title],
    meta.subtitle ? [meta.subtitle] : [],
    ['Generated', formatReportDate(meta.generatedAt || new Date()) + ' (EAT)'],
    [],
    ['Filters'],
    ...meta.filters.map(([k, v]) => [k, v]),
    [],
    ['Totals'],
    ...meta.totals.map(([k, v]) => [k, v]),
    [],
    ['Records', rows.length],
  ];
  const summaryWs = XLSX.utils.aoa_to_sheet(summary);
  summaryWs['!cols'] = [{ wch: 34 }, { wch: 48 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, summaryWs, 'Summary');
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer;
}

// ──────────────────────────────────────────────
// PDF
// ──────────────────────────────────────────────

export function buildPdf<T>(columns: ReportColumn<T>[], rows: T[], meta: ReportMeta): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true, info: { Title: meta.title } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const cols = columns.filter((c) => !c.pdfHidden);
    const left = doc.page.margins.left;
    const usable = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const weightSum = cols.reduce((a, c) => a + (c.pdfWidth || 1), 0);
    const widths = cols.map((c) => (usable * (c.pdfWidth || 1)) / weightSum);
    const bottomLimit = () => doc.page.height - doc.page.margins.bottom - 18;
    const ink = '#1C1B18';
    const muted = '#5C5850';
    const rule = '#D6D3D1';

    // Title block
    doc.fillColor(ink).font('Helvetica-Bold').fontSize(15).text(meta.title, left, doc.page.margins.top);
    if (meta.subtitle) doc.font('Helvetica').fontSize(9.5).fillColor(muted).text(meta.subtitle);
    doc.font('Helvetica').fontSize(8.5).fillColor(muted).text(`Generated ${formatReportDate(meta.generatedAt || new Date())} (EAT)`);
    doc.moveDown(0.4);
    const filterLine = meta.filters.map(([k, v]) => `${k}: ${v}`).join('   ·   ');
    if (filterLine) doc.fontSize(8.5).fillColor(ink).text(filterLine, { width: usable });

    if (meta.totals.length) {
      doc.moveDown(0.5);
      const boxTop = doc.y;
      const perRow = 4;
      const cellW = usable / perRow;
      meta.totals.forEach(([k, v], i) => {
        const x = left + (i % perRow) * cellW;
        const y = boxTop + Math.floor(i / perRow) * 30;
        doc.font('Helvetica').fontSize(7.5).fillColor(muted).text(k.toUpperCase(), x, y, { width: cellW - 8 });
        doc.font('Helvetica-Bold').fontSize(10.5).fillColor(ink).text(v, x, y + 10, { width: cellW - 8 });
      });
      doc.y = boxTop + Math.ceil(meta.totals.length / perRow) * 30 + 4;
    }
    doc.moveDown(0.6);

    const drawHeader = () => {
      const y = doc.y;
      doc.rect(left, y, usable, 18).fill('#F5F5F4');
      let x = left;
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(ink);
      cols.forEach((c, i) => {
        const alignRight = c.type === 'money' || c.type === 'int';
        doc.text(c.header, x + 4, y + 5, { width: widths[i] - 8, align: alignRight ? 'right' : 'left', lineBreak: false, ellipsis: true });
        x += widths[i];
      });
      doc.y = y + 18;
    };

    drawHeader();
    doc.font('Helvetica').fontSize(7.5);

    if (rows.length === 0) {
      doc.moveDown(1).fillColor(muted).fontSize(9).text('No records match the selected filters.', left, doc.y, { width: usable, align: 'center' });
    }

    rows.forEach((row) => {
      const values = cols.map((c) => displayValue(c, row));
      doc.font('Helvetica').fontSize(7.5);
      const rowHeight = Math.max(
        14,
        ...values.map((v, i) => doc.heightOfString(v || ' ', { width: widths[i] - 8 }) + 6)
      );
      if (doc.y + rowHeight > bottomLimit()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
        drawHeader();
        doc.font('Helvetica').fontSize(7.5);
      }
      const y = doc.y;
      let x = left;
      doc.fillColor(ink);
      cols.forEach((c, i) => {
        const alignRight = c.type === 'money' || c.type === 'int';
        doc.text(values[i], x + 4, y + 3, { width: widths[i] - 8, align: alignRight ? 'right' : 'left' });
        x += widths[i];
      });
      doc.moveTo(left, y + rowHeight).lineTo(left + usable, y + rowHeight).lineWidth(0.5).strokeColor(rule).stroke();
      doc.y = y + rowHeight;
    });

    // Page numbers
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const bottom = doc.page.height - doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor(muted)
        .text(`${meta.title} · Page ${i - range.start + 1} of ${range.count}`, left, bottom + 8, { width: usable, align: 'right', lineBreak: false });
    }

    doc.end();
  });
}
