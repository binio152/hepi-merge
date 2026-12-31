import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import { strToU8, zipSync, Zip, ZipDeflate } from 'fflate';
import { listSheets, parseData, validateXlsxContainer, XlsxContainerError } from '../src/batch';
import { MAX_XLSX_ENTRIES, MAX_XLSX_ENTRY_BYTES } from '../src/batch/xlsx-guard';

function workbook(compression = true): Uint8Array {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Báo cáo'], ['Tên', 'Mã'], ['Lê Bình', '0001']]);
  XLSX.utils.book_append_sheet(book, sheet, 'Hồ sơ');
  return new Uint8Array(XLSX.write(book, { bookType: 'xlsx', type: 'array', compression }));
}

function directory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (view.getUint32(end, true) !== 0x06054b50) end--;
  let pos = view.getUint32(end + 16, true);
  const count = view.getUint16(end + 10, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const size = view.getUint32(pos + 24, true);
    const compressed = view.getUint32(pos + 20, true);
    const method = view.getUint16(pos + 10, true);
    const local = view.getUint32(pos + 42, true);
    const nameLength = view.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
    const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    entries.push({ central: pos, local, data, name, method, size, compressed });
    pos += 46 + nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
  }
  return { view, end, entries };
}
const rejectContainer = (input: Uint8Array, message?: RegExp) => {
  assert.throws(() => validateXlsxContainer(input), (error: unknown) =>
    error instanceof XlsxContainerError && (!message || message.test(error.message)), `expected XLSX rejection ${message ?? ''}`);
};

test('normal stored and compressed OOXML container, header row and sheet names', () => {
  for (const compressed of [false, true]) {
    const input = workbook(compressed);
    validateXlsxContainer(input);
    assert.deepEqual(listSheets(input), ['Hồ sơ']);
    const data = parseData(input, 'report.xlsx', { headerRow: 2 });
    assert.equal(data.headerRow, 2);
    assert.equal(data.rows[0].values.Mã, '0001');
  }
});

test('reject truncated file, undeclared trailing garbage and fake EOCD signature in comment', () => {
  const input = workbook();
  rejectContainer(input.slice(0, -1), /thư mục|Thư mục/);
  const trailing = new Uint8Array(input.length + 1);
  trailing.set(input); trailing[input.length] = 1;
  rejectContainer(trailing, /thư mục|Thư mục/);
  const comment = new Uint8Array(input.length + 4);
  comment.set(input);
  const view = new DataView(comment.buffer);
  view.setUint16(input.length - 2, 4, true);
  view.setUint32(input.length, 0x06054b50, true);
  rejectContainer(comment, /thư mục|Thư mục/);
  assert.throws(() => parseData(trailing, 'bad.xlsx'), XlsxContainerError);
});

test('reject declared expansion and excessive entry counts before inflation without large fixtures', () => {
  const input = workbook();
  const { view, entries } = directory(input);
  view.setUint32(entries[0].central + 24, MAX_XLSX_ENTRY_BYTES + 1, true);
  view.setUint32(entries[0].local + 22, MAX_XLSX_ENTRY_BYTES + 1, true);
  rejectContainer(input, /giải nén vượt/);
  const tooMany = workbook();
  const excessive = directory(tooMany);
  excessive.view.setUint16(excessive.end + 8, MAX_XLSX_ENTRIES + 1, true);
  excessive.view.setUint16(excessive.end + 10, MAX_XLSX_ENTRIES + 1, true);
  rejectContainer(tooMany, /Số mục ZIP/);
});

test('reject central aggregate inflated size above cap across individually bounded entries', () => {
  let seed = 0x8adc121a;
  const pseudoRandom = () => Uint8Array.from({ length: 48 * 1024 }, () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return seed & 255;
  });
  const input = zipSync({
    '[Content_Types].xml': pseudoRandom(),
    'xl/workbook.xml': pseudoRandom(),
  }, { level: 1 });
  const { view, entries } = directory(input);
  // Two ~48 KiB entries claim 40 MiB each; individually under 48 MiB and
  // under the DEFLATE ratio bound, but together exceed 64 MiB before inflation.
  assert.ok(entries.every(entry => entry.method === 8 && entry.compressed * 1032 > 40 * 1024 * 1024));
  for (const entry of entries) {
    view.setUint32(entry.central + 24, 40 * 1024 * 1024, true);
    view.setUint32(entry.local + 22, 40 * 1024 * 1024, true);
  }
  rejectContainer(input, /giới hạn an toàn 64 MiB/);
});

test('reject inconsistent local header, unsupported encryption/flags/compression and ZIP64 extra', () => {
  const mismatch = workbook();
  let d = directory(mismatch);
  d.view.setUint32(d.entries[0].local + 22, d.entries[0].size + 1, true);
  rejectContainer(mismatch, /kích thước ZIP cục bộ/);
  const encrypted = workbook();
  d = directory(encrypted);
  d.view.setUint16(d.entries[0].central + 8, 1, true);
  d.view.setUint16(d.entries[0].local + 6, 1, true);
  rejectContainer(encrypted, /mã hóa/);
  const unsupported = workbook();
  d = directory(unsupported);
  d.view.setUint16(d.entries[0].central + 10, 99, true);
  d.view.setUint16(d.entries[0].local + 8, 99, true);
  rejectContainer(unsupported, /phương pháp nén/);
  const zip64 = zipSync({
    '[Content_Types].xml': strToU8('hello'),
    'xl/workbook.xml': [strToU8('test'), { extra: { 0x1234: new Uint8Array(16) } }],
  });
  const z64 = directory(zip64);
  const target = z64.entries.find(entry => entry.name === 'xl/workbook.xml')!;
  // The writer itself forbids ZIP64; patch a normal extra identifier without larger data.
  z64.view.setUint16(target.central + 46 + z64.view.getUint16(target.central + 28, true), 1, true);
  z64.view.setUint16(target.local + 30 + z64.view.getUint16(target.local + 26, true), 1, true);
  rejectContainer(zip64, /ZIP64/);
});

test('reject forged offsets, path traversal, duplicate paths, macros and non-XLSX containers', () => {
  const overlap = workbook();
  const d = directory(overlap);
  d.view.setUint32(d.entries[1].central + 42, d.entries[0].local, true);
  rejectContainer(overlap, /cục bộ/);
  const minimal = { '[Content_Types].xml': strToU8('type'), 'xl/workbook.xml': strToU8('workbook') };
  for (const name of ['xl/../evil.xml', 'xl/%2e%2e/evil.xml', 'xl/%5c/evil.xml', 'xl/__proto__/evil.xml', 'xl/vbaProject.bin']) {
    rejectContainer(zipSync({ ...minimal, [name]: strToU8('evil') }), /đường dẫn|Đường dẫn|macro/);
  }
  rejectContainer(zipSync({ ...minimal, 'xl/a.xml': strToU8('1'), 'xl/A.xml': strToU8('2') }), /trùng/);
  rejectContainer(zipSync({ 'word/document.xml': strToU8('not Excel') }), /workbook/);
});

test('streaming CRC detects damaged data, corrupt DEFLATE and forged small size', () => {
  const stored = workbook(false);
  let d = directory(stored);
  const storedEntry = d.entries.find(item => item.size > 2)!;
  stored[storedEntry.data] ^= 0x01;
  rejectContainer(stored, /CRC/);

  const invalidDeflate = workbook(true);
  d = directory(invalidDeflate);
  const deflateEntry = d.entries.find(item => item.method === 8 && item.size > 2)!;
  invalidDeflate[deflateEntry.data] = 0x07; // DEFLATE reserved block type
  rejectContainer(invalidDeflate, /bị hỏng|bị cắt|CRC/);

  const forged = workbook(true);
  d = directory(forged);
  const entry = d.entries.find(item => item.method === 8 && item.size > 2)!;
  // Both local and central declarations match each other but lie about expanded bytes.
  d.view.setUint32(entry.local + 22, 1, true);
  d.view.setUint32(entry.central + 24, 1, true);
  rejectContainer(forged, /lớn hơn kích thước/);
  assert.throws(() => listSheets(forged), XlsxContainerError);
});

test('supports ordinary ZIP data descriptors while rejecting a corrupted descriptor', () => {
  const chunks: Uint8Array[] = [];
  const archive = new Zip((error, chunk) => { if (error) throw error; chunks.push(chunk); });
  for (const name of ['[Content_Types].xml', 'xl/workbook.xml']) {
    const file = new ZipDeflate(name);
    archive.add(file);
    file.push(strToU8('placeholder'), true);
  }
  archive.end();
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const zip = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { zip.set(chunk, at); at += chunk.length; }
  const { view, entries } = directory(zip);
  // fflate's stream writer emits a local data descriptor but fails to mirror bit 3 in
  // its central header. Set it to the valid ZIP form before checking.
  for (const entry of entries) view.setUint16(entry.central + 8, view.getUint16(entry.local + 6, true), true);
  validateXlsxContainer(zip);
  const last = entries.at(-1)!;
  let descriptor = last.data + last.compressed;
  if (view.getUint32(descriptor, true) === 0x08074b50) descriptor += 4;
  view.setUint32(descriptor + 8, last.size + 1, true);
  rejectContainer(zip, /Mô tả dữ liệu ZIP/);
});

test('formula caches and displayed hyperlink labels only, no link opening or calculation', () => {
  const sheet = XLSX.utils.aoa_to_sheet([['Công thức', 'Liên kết', 'Mã'], [42, 'Nhãn an toàn', '0001']]);
  sheet.A2.f = 'WEBSERVICE("https://example.invalid/secret")';
  sheet.A2.v = 42;
  sheet.A2.t = 'n';
  sheet.B2.l = { Target: 'https://example.invalid/private', Tooltip: 'Không mở' };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Dữ liệu');
  const xlsx = new Uint8Array(XLSX.write(book, { bookType: 'xlsx', type: 'array', compression: true }));
  const oldFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => { fetches++; throw new Error('Network is forbidden'); }) as typeof fetch;
  try {
    const data = parseData(xlsx, 'formula.xlsx');
    assert.equal(data.rows[0].values['Công thức'], '42');
    assert.equal(data.rows[0].values['Liên kết'], 'Nhãn an toàn');
    assert.equal(data.rows[0].values.Mã, '0001');
    assert.ok(data.warnings.some(w => w.includes('không tính lại')));
    assert.ok(data.warnings.some(w => w.includes('không mở liên kết')));
    const raw = parseData(strToU8('Tên,Mã\n=WEBSERVICE("https://example.invalid"),0002'), 'raw.csv');
    assert.equal(raw.rows[0].values.Tên, '=WEBSERVICE("https://example.invalid")');
    assert.equal(fetches, 0);
  } finally { globalThis.fetch = oldFetch; }
});

test('formula without a cached result remains blank and warns instead of disappearing or becoming zero', () => {
  const sheet = XLSX.utils.aoa_to_sheet([['Tên', 'Tính'], ['Bình', null]]);
  sheet.B2 = { t: 'z', f: '1+2', v: 0 };
  sheet['!ref'] = 'A1:B2';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Data');
  const xlsx = new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }));
  const data = parseData(xlsx, 'cache.xlsx');
  assert.equal(data.rows[0].values['Tính'], '');
  assert.ok(data.warnings.some(w => w.includes('chưa có kết quả')));
});
