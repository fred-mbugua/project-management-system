import { detectFileKind, looksLikeText, verifyFileSignature } from '../src/utils/fileSignature';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const PDF = Buffer.from('%PDF-1.7\n...');
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]);
const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00]);

describe('detectFileKind', () => {
  it('recognises common signatures', () => {
    expect(detectFileKind(PNG)).toBe('png');
    expect(detectFileKind(PDF)).toBe('pdf');
    expect(detectFileKind(ZIP)).toBe('zip');
    expect(detectFileKind(OLE)).toBe('ole');
    expect(detectFileKind(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('svg');
    expect(detectFileKind(Buffer.from('name,serial\nDrill,SN1\n'))).toBe('text');
    expect(detectFileKind(ELF)).toBe('unknown');
  });

  it('treats Windows-1252 CSV as text but binary data as not text', () => {
    expect(looksLikeText(Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x31, 0x0d, 0x0a]))).toBe(true);
    expect(looksLikeText(Buffer.from([0x41, 0x00, 0x42]))).toBe(false);
  });
});

describe('verifyFileSignature', () => {
  it('accepts genuine files for the profile', () => {
    expect(verifyFileSignature('logo.png', PNG, 'image').ok).toBe(true);
    expect(verifyFileSignature('quote.pdf', PDF, 'document').ok).toBe(true);
    expect(verifyFileSignature('assets.xlsx', ZIP, 'spreadsheet').ok).toBe(true);
    expect(verifyFileSignature('assets.CSV', Buffer.from('a,b\n1,2'), 'spreadsheet').ok).toBe(true);
  });

  it('rejects content that does not match the extension', () => {
    expect(verifyFileSignature('invoice.pdf', ELF, 'document').ok).toBe(false);
    expect(verifyFileSignature('logo.png', Buffer.from('<html><script>x</script></html>'), 'image').ok).toBe(false);
    expect(verifyFileSignature('assets.csv', ZIP, 'spreadsheet').ok).toBe(false);
  });

  it('rejects extensions outside the profile, including macro and legacy Excel for imports', () => {
    expect(verifyFileSignature('run.exe', ELF, 'document').ok).toBe(false);
    expect(verifyFileSignature('book.xlsm', ZIP, 'spreadsheet').ok).toBe(false);
    expect(verifyFileSignature('book.xls', OLE, 'spreadsheet').ok).toBe(false);
    expect(verifyFileSignature('empty.csv', Buffer.alloc(0), 'spreadsheet').ok).toBe(false);
  });
});
