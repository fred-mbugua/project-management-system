import * as XLSX from 'xlsx';
import zlib from 'zlib';
import { cleanCell, ImportColumn, parseFlexibleDate, readImportFile } from '../src/utils/spreadsheetImport';

const COLUMNS: ImportColumn[] = [
  { key: 'name', header: 'Name', required: true },
  { key: 'serialNumber', header: 'Serial number', aliases: ['s/n'] },
  { key: 'receivedDate', header: 'Date received', type: 'date' },
];

function xlsxOf(rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), 'Assets');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** Minimal stored zip whose central directory claims a huge unpacked size. */
function zipBomb(): Buffer {
  const name = Buffer.from('xl/worksheets/sheet1.xml');
  const data = Buffer.from('<x/>');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(900 * 1024 * 1024, 24); // claims 900 MB
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOffset = local.length + name.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, name, data, central, name, eocd]);
}

describe('readImportFile', () => {
  it('reads CSV with aliases, skips blank rows and keeps formulas as plain text', () => {
    const csv = Buffer.from('Name,S/N,Ignored col\n=HYPERLINK("http://x"),SN-1,zzz\n,,\n\'=SUM(A1),SN-2,\n');
    const r = readImportFile('assets.csv', csv, COLUMNS);
    expect(r.ok).toBe(true);
    expect(r.records).toEqual([
      { rowNumber: 2, values: { name: '=HYPERLINK("http://x")', serialNumber: 'SN-1' } },
      { rowNumber: 4, values: { name: '=SUM(A1)', serialNumber: 'SN-2' } },
    ]);
    expect(r.unknownHeaders).toEqual(['Ignored col']);
  });

  it('never turns hostile headers into object keys', () => {
    const csv = Buffer.from('Name,__proto__,constructor\nDrill,{"polluted":1},x\n');
    const r = readImportFile('a.csv', csv, COLUMNS);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.records[0].values)).toEqual(['name']);
    expect(({} as any).polluted).toBeUndefined();
  });

  it('requires the Name column', () => {
    const r = readImportFile('a.csv', Buffer.from('Serial number\nSN1\n'), COLUMNS);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Missing required column: Name/);
  });

  it('decodes Windows-1252 CSV from Excel', () => {
    const csv = Buffer.from([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x43, 0x61, 0x66, 0xe9, 0x0a]); // "Name\nCafé" in 1252
    expect(readImportFile('a.csv', csv, COLUMNS).records[0].values.name).toBe('Café');
  });

  it('reads XLSX, including real date cells, without evaluating formulas', () => {
    const buf = xlsxOf([
      ['Name', 'Date received'],
      ['Generator', new Date(2026, 2, 15)],
      ['Laptop', '15/03/2026'],
    ]);
    const r = readImportFile('assets.xlsx', buf, COLUMNS);
    expect(r.ok).toBe(true);
    expect(r.records.map((x) => x.values.receivedDate)).toEqual(['2026-03-15', '15/03/2026']);
  });

  it('caps the number of rows read', () => {
    const csv = Buffer.from('Name\n' + Array.from({ length: 30 }, (_, i) => `A${i}`).join('\n'));
    const r = readImportFile('a.csv', csv, COLUMNS, 10);
    expect(r.records).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });

  it('rejects renamed, macro, legacy and oversized files', () => {
    expect(readImportFile('a.xlsx', Buffer.from('Name\nx'), COLUMNS).ok).toBe(false); // text posing as xlsx
    expect(readImportFile('a.csv', zlib.gzipSync('Name\nx'), COLUMNS).ok).toBe(false); // binary posing as csv
    expect(readImportFile('a.xlsm', xlsxOf([['Name'], ['x']]), COLUMNS).ok).toBe(false);
    expect(readImportFile('a.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), COLUMNS).ok).toBe(false);
    expect(readImportFile('a.csv', Buffer.alloc(6 * 1024 * 1024, 0x41), COLUMNS).ok).toBe(false);
  });

  it('rejects zip bombs by their declared unpacked size', () => {
    const r = readImportFile('bomb.xlsx', zipBomb(), COLUMNS);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/too large once opened/);
  });
});

describe('cell and date helpers', () => {
  it('strips control characters and caps length', () => {
    expect(cleanCell('  a\u0000b\u0007c  ')).toBe('abc');
    expect(cleanCell('x'.repeat(6000))).toHaveLength(5000);
  });

  it('parses ISO and day-first dates strictly', () => {
    expect(parseFlexibleDate('2026-03-05')).toBe('2026-03-05');
    expect(parseFlexibleDate('5/3/2026')).toBe('2026-03-05');
    expect(parseFlexibleDate('31/02/2026')).toBe('invalid');
    expect(parseFlexibleDate('March 5')).toBe('invalid');
    expect(parseFlexibleDate('')).toBeNull();
  });
});
