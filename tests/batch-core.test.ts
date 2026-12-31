import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import type { Attachment, DataRow } from '../src/contracts';
import {
  parseData, readDataFile, listSheets, mapFields, preflight, isValidEmail,
  safeFilename, substituteTokens, runBatch, packageBatch, buildManifestCsv,
} from '../src/batch/index';

const bytes = (text: string) => strToU8(text);
const makeAttachment = (filename: string, contents = 'PDF test', mimeType = 'application/pdf'): Attachment => ({ filename, mimeType, bytes: bytes(contents) });
function fixtureWorkbook(): Uint8Array {
  const first = XLSX.utils.aoa_to_sheet([
    ['Báo cáo'],
    ['Tên', 'Mã', 'Ngày sinh', 'Tên', ''],
    ['Nguyễn Văn A', 123, 44927, 'Phòng 1', ''],
    ['', '', '', '', ''],
    ['Trần Thị B', '00123456789012345', 45659, 'Phòng 2', ''],
  ]);
  first.B3.z = '000000';
  first.C3.z = 'dd/mm/yyyy';
  first.C5.z = 'dd/mm/yyyy';
  const second = XLSX.utils.aoa_to_sheet([['Tên', 'Mã'], ['Lê Văn C', '0003']]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, first, 'Hồ sơ');
  XLSX.utils.book_append_sheet(workbook, second, 'Nhân viên');
  return new Uint8Array(XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }));
}
test('Excel selects worksheet and absolute header row, preserves display format and source-based IDs', () => {
  const input = fixtureWorkbook();
  assert.deepEqual(listSheets(input), ['Hồ sơ', 'Nhân viên']);
  const data = parseData(input, 'hoso.xlsx', { sheetName: 'Hồ sơ', headerRow: 2 });
  assert.deepEqual(data.columns, ['Tên', 'Mã', 'Ngày sinh', 'Tên (2)', 'Cột E']);
  assert.deepEqual(data.rows.map(x => x.id), ['S1-R3', 'S1-R5']);
  assert.equal(data.rows[0].values.Mã, '000123');
  assert.equal(data.rows[0].values['Ngày sinh'], '01/01/2023');
  assert.equal(data.rows[1].values.Mã, '00123456789012345');
  assert.equal(data.rows[1].values['Tên (2)'], 'Phòng 2');
  assert.ok(data.warnings.some(x => x.includes('tiêu đề trùng')));
  assert.ok(data.warnings.some(x => x.includes('hàng hoàn toàn trống')));
  const alternate = parseData(input, 'hoso.xlsx', { sheetName: 'Nhân viên' });
  assert.equal(alternate.rows[0].id, 'S2-R2');
  assert.equal(alternate.rows[0].values.Mã, '0003');
});

test('CSV preserves UTF-8, multiline cells, commas, leading zeros and date strings', async () => {
  const input = bytes('\uFEFFTên,Mã,Ngày,Địa chỉ\r\n"Nguyễn, An",000123,01/02/2024,"Thủ Đức\nTP.HCM"\r\n');
  const source = new File([input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer], 'hoso.csv');
  const data = await readDataFile(source);
  assert.equal(data.sourceName, 'hoso.csv');
  assert.deepEqual(data.columns, ['Tên', 'Mã', 'Ngày', 'Địa chỉ']);
  assert.deepEqual({ ...data.rows[0].values }, { Tên: 'Nguyễn, An', Mã: '000123', Ngày: '01/02/2024', 'Địa chỉ': 'Thủ Đức\nTP.HCM' });
});
test('UTF-8 without BOM and UTF-16 with BOM decode Vietnamese instead of legacy mojibake', () => {
  const content = 'Tên,Mã\r\nHuỳnh Ánh,0001';
  assert.equal(parseData(bytes(content), 'plain.csv').rows[0].values.Tên, 'Huỳnh Ánh');
  const encoded = new Uint8Array(content.length * 2 + 2);
  encoded.set([255, 254]);
  const view = new DataView(encoded.buffer);
  for (let i = 0; i < content.length; i++) view.setUint16(2 + i * 2, content.charCodeAt(i), true);
  assert.equal(parseData(encoded, 'utf16.csv').rows[0].values.Mã, '0001');
  assert.throws(() => parseData(Uint8Array.from([0x41, 0x2c, 0xff, 0x0a]), 'bad.csv'), /CSV phải dùng mã hóa/);
});
test('invalid media, sheet and header are rejected explicitly', () => {
  assert.throws(() => parseData(bytes('abc'), 'broken.xlsx'), /định dạng Excel/);
  assert.throws(() => parseData(new Uint8Array(), 'empty.csv'), /trống/);
  assert.throws(() => parseData(fixtureWorkbook(), 'test.xlsx', { sheetName: 'Không tồn tại' }), /sheet/);
  assert.throws(() => parseData(fixtureWorkbook(), 'test.xlsx', { headerRow: 200 }), /tiêu đề/);
  assert.throws(() => parseData(fixtureWorkbook(), 'test.csv'), /định dạng văn bản/);
});
test('duplicate and prototype-like headers remain separate own keys', () => {
  const data = parseData(bytes('name,Name,__proto__,constructor,\r\nAn,Bình,x,y,z'), 'test.csv');
  assert.deepEqual(data.columns, ['name', 'Name (2)', '__proto__', 'constructor', 'Cột E']);
  assert.equal(data.rows[0].values.__proto__, 'x');
  assert.equal(data.rows[0].values.constructor, 'y');
  assert.equal(Object.getPrototypeOf(data.rows[0].values), null);
  const mapped = mapFields(data.rows[0], [{ fieldId: '__proto__', column: 'name' }, { fieldId: 'f2', column: 'name' }]);
  assert.deepEqual({ ...mapped }, { ['__proto__']: 'An', f2: 'An' });
  assert.equal(Object.getPrototypeOf(mapped), null);
});

test('preflight flags missing required mappings, duplicate bindings, invalid email; warns about colliding filenames', () => {
  const data = parseData(bytes('Tên,Email,Mã\r\nAn,an@example.com,001\r\nAN,not-an-email,\r\n'), 'test.csv');
  const audit = preflight(data, [
    { fieldId: 'f1', column: 'Tên' },
    { fieldId: 'f1', column: 'Tên' },
    { fieldId: 'f2', column: 'Mã' },
    { fieldId: 'f3', column: 'missing' },
  ], { recipientColumn: 'Email', filenameColumn: 'Tên', requiredFieldIds: ['f1', 'f2', 'f4'] });
  assert.equal(audit.valid, false);
  for (const code of ['duplicate_binding', 'missing_column', 'unbound_required', 'invalid_email', 'empty_required', 'duplicate_filename']) {
    assert.ok(audit.issues.some(issue => issue.code === code), `missing issue ${code}`);
  }
  assert.equal(audit.issues.find(issue => issue.code === 'duplicate_filename')?.severity, 'warning');
  assert.equal(preflight(data, [{ fieldId: 'f1', column: 'Tên' }]).valid, true);
});
test('map fields never silently accepts duplicate IDs or unknown columns; token substitution is explicit', () => {
  const row: DataRow = { id: 'r1', values: { Tên: 'Nguyễn An', Mã: '001', Template: '{Tên}', Note: '' } };
  assert.deepEqual({ ...mapFields(row, [{ fieldId: 'name', column: 'Tên' }, { fieldId: 'code', column: 'Mã' }]) }, { name: 'Nguyễn An', code: '001' });
  assert.throws(() => mapFields(row, [{ fieldId: 'name', column: 'Tên' }, { fieldId: 'name', column: 'Mã' }]), /nhiều lần/);
  assert.throws(() => mapFields(row, [{ fieldId: 'name', column: 'Không có' }]), /Không tìm thấy cột/);
  assert.equal(substituteTokens('Xin chào {Tên}. Mã {{Mã}} / {{Template}}', row), 'Xin chào Nguyễn An. Mã 001 / {Tên}');
  assert.throws(() => substituteTokens('{Unknown}', row), /Không tìm thấy cột/);
});
test('email checks prevent injection and ambiguous multiple recipients', () => {
  for (const input of ['x@example.com', ' a+b.foo@example.co.uk ']) assert.equal(isValidEmail(input), true);
  for (const input of ['foo\r\nBcc: x@example.com', 'a@b.com,c@d.com', 'a@b', 'a..b@example.com', '.a@example.com', 'a@-example.com', 'a@x..com', 'foo@example.com\r\n']) assert.equal(isValidEmail(input), false, input);
});
test('safe filenames sanitize path traversal, reserved names, invisible controls and UTF-8 length', () => {
  assert.equal(safeFilename('../../abc\\def.pdf'), '.._.._abc_def.pdf');
  assert.equal(safeFilename('CON.pdf'), '_CON.pdf');
  assert.equal(safeFilename('  ...  ', 'Ho-so-42'), 'Ho-so-42');
  assert.equal(safeFilename('Nguyễn Văn A. '), 'Nguyễn Văn A');
  assert.equal(safeFilename('test\u202e.pdf'), 'test_.pdf');
  assert.ok(new TextEncoder().encode(safeFilename('ệ'.repeat(100))).length <= 120);
});

test('100 reordered rows retain explicit mappings, unique case-folded folders and exact archive contents', async () => {
  const rows = Array.from({ length: 100 }, (_, i): DataRow => ({ id: `row-${i}`, values: {
    Tên: i % 2 ? 'Nguyễn An' : 'NGUYỄN AN',
    Mã: String(i).padStart(5, '0'),
    Email: `user${i}@example.com`,
  } })).reverse();
  const progress: number[] = [];
  const report = await runBatch({
    rows, filenameColumn: 'Tên',
    onProgress: p => progress.push(p.completed),
    generate: async (row, filename) => ({
      documents: [makeAttachment(`${filename}.pdf`, mapFields(row, [{ fieldId: 'code', column: 'Mã' }]).code)],
      eml: makeAttachment(`${filename}.eml`, row.values.Email, 'message/rfc822'),
    }),
  });
  assert.deepEqual([report.total, report.completed, report.succeeded, report.failed, report.cancelled], [100, 100, 100, 0, 0]);
  assert.deepEqual(progress, Array.from({ length: 101 }, (_, i) => i));
  assert.equal(new Set(report.results.map(r => r.filename.toLowerCase())).size, 100);
  const archive = unzipSync(packageBatch(report));
  assert.equal(Object.keys(archive).length, 202);
  const manifest = JSON.parse(strFromU8(archive['report.json']));
  assert.equal(manifest.entries.length, 100);
  for (const [i, entry] of manifest.entries.entries()) {
    assert.equal(entry.id, rows[i].id);
    assert.equal(entry.status, 'success');
    assert.equal(strFromU8(archive[entry.files[0].path]), rows[i].values.Mã);
    assert.equal(strFromU8(archive[entry.files[1].path]), rows[i].values.Email);
    assert.equal(archive[entry.files[0].path].length, entry.files[0].bytes);
  }
});

test('failed rows keep exact error and never include partial documents; successful rows still package', async () => {
  const rows = ['good-1', 'bad', 'good-2'].map(id => ({ id, values: {} }));
  const result = await runBatch({ rows, generate: async (row, filename) => {
    if (row.id === 'bad') throw new Error('Không tạo được PDF');
    return { documents: [makeAttachment(`${filename}.pdf`)] };
  } });
  assert.deepEqual(result.results.map(x => x.status), ['success', 'failed', 'success']);
  assert.equal(result.results[1].error, 'Không tạo được PDF');
  assert.equal(result.results[1].documents.length, 0);
  const archive = unzipSync(packageBatch(result));
  assert.equal(Object.keys(archive).length, 4);
  assert.ok(strFromU8(archive['report.csv']).includes('Không tạo được PDF'));
});
test('invalid generator outputs are rejected rather than renamed or mixed', async () => {
  const rows = ['paths', 'duplicates', 'empty', 'bad-eml'].map(id => ({ id, values: {} }));
  const result = await runBatch({ rows, generate: async row => {
    if (row.id === 'paths') return { documents: [makeAttachment('../private.pdf')] };
    if (row.id === 'duplicates') return { documents: [makeAttachment('A.pdf'), makeAttachment('a.pdf')] };
    if (row.id === 'empty') return { documents: [] };
    return { documents: [makeAttachment('x.pdf')], eml: makeAttachment('x.eml', 'test', 'text/plain') };
  } });
  assert.equal(result.failed, 4);
  assert.ok(result.results.every(row => row.status === 'failed' && row.documents.length === 0));
  assert.deepEqual(Object.keys(unzipSync(packageBatch(result))).sort(), ['report.csv', 'report.json']);
});
test('abort cancels current and remaining rows, preserving already confirmed outputs', async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const result = await runBatch({
    rows: ['r1', 'r2', 'r3'].map(id => ({ id, values: {} })),
    signal: controller.signal,
    generate: async (row, filename) => {
      calls.push(row.id);
      if (row.id === 'r2') controller.abort();
      return { documents: [makeAttachment(`${filename}.pdf`)] };
    }
  });
  assert.deepEqual(calls, ['r1', 'r2']);
  assert.deepEqual(result.results.map(x => x.status), ['success', 'cancelled', 'cancelled']);
  assert.equal(result.aborted, true);
  assert.equal(result.completed, 1);
  assert.equal(Object.keys(unzipSync(packageBatch(result))).length, 3);
});
test('memory budget stops retaining new oversized rows and reports error', async () => {
  const report = await runBatch({ rows: [{ id: 'r1', values: {} }, { id: 'r2', values: {} }], maxOutputBytes: 6,
    generate: async (_, filename) => ({ documents: [makeAttachment(`${filename}.pdf`, '1234')] }) });
  assert.equal(report.succeeded, 1);
  assert.equal(report.failed, 1);
  assert.match(report.results[1].error!, /giới hạn bộ nhớ/);
  assert.throws(() => packageBatch(report, 1), /quá lớn/);
});
test('CSV blocks formula injection while JSON preserves values exactly and report folder names are reserved', async () => {
  const rows = [{ id: '=2+2', values: { Tên: 'Report.csv' } }, { id: '-oops', values: { Tên: 'report.json' } }];
  const result = await runBatch({ rows, filenameColumn: 'Tên', generate: async (_, filename) => ({ documents: [makeAttachment(`${filename}.pdf`)] }) });
  assert.ok(result.results.every(row => !['report.csv', 'report.json'].includes(row.filename.toLowerCase())));
  const csv = buildManifestCsv(result);
  assert.ok(csv.includes("'=2+2"));
  assert.ok(csv.includes("'-oops"));
  const files = unzipSync(packageBatch(result));
  assert.equal(JSON.parse(strFromU8(files['report.json'])).entries[0].id, '=2+2');
});
test('duplicate IDs and tampered report counters fail safely', async () => {
  const rows = [{ id: 'r1', values: {} }, { id: 'r1', values: {} }];
  await assert.rejects(runBatch({ rows, generate: async () => ({ documents: [] }) }), /trùng/);
  const result = await runBatch({ rows: [rows[0]], generate: async () => ({ documents: [makeAttachment('one.pdf')] }) });
  assert.throws(() => packageBatch({ ...result, succeeded: 0, failed: 1 }), /không đầy đủ/);
});

test('documents may be empty only with explicit EML-only mode and intact MIME framing', async () => {
  const { buildEml } = await import('../src/mail');
  const generated = makeAttachment('record.pdf', '%PDF-1.4\nsynthetic');
  const mail = await buildEml({ recipient: 'a@example.invalid', subject: 'Test', body: 'Synthetic', attachments: [generated] });
  const row = { id: 'only-1', values: {} };
  const missingMode = await runBatch({ rows: [row], generate: async () => ({ documents: [], eml: mail }) });
  assert.equal(missingMode.failed, 1);
  const contradictoryMode = await runBatch({ rows: [row], generate: async () => ({ documents: [generated], eml: mail, emlOnly: true }) });
  assert.equal(contradictoryMode.failed, 1);
  const truncated = { ...mail, bytes: mail.bytes.subarray(0, mail.bytes.length - 12) };
  const broken = await runBatch({ rows: [row], generate: async () => ({ documents: [], eml: truncated, emlOnly: true }) });
  assert.equal(broken.failed, 1);
  const ready = await runBatch({ rows: [row], generate: async () => ({ documents: [], eml: mail, emlOnly: true }) });
  assert.equal(ready.succeeded, 1);
  assert.deepEqual(Object.keys(unzipSync(packageBatch(ready))).sort(), ['only-1/message.eml', 'report.csv', 'report.json']);
  const invalidPdf = { ...ready, results: [{ ...ready.results[0], documents: [generated] }] };
  assert.throws(() => packageBatch(invalidPdf), /chỉ EML/);
  const invalidMode = { ...ready, results: [{ ...ready.results[0], emlOnly: undefined }] };
  assert.throws(() => packageBatch(invalidMode), /chưa tạo được tài liệu/);
});
