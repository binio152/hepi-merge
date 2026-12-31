import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PDFDocument } from '@pdfme/pdf-lib';
import PostalMime from 'postal-mime';
import { strFromU8, unzipSync } from 'fflate';
import type { DataSet, FieldBinding } from '../src/contracts';
import { packageBatch, type BatchReport } from '../src/batch';
import { addPdfField, createPdfTemplate, type PdfTemplate } from '../src/pdf/engine';
import { jobOutputName, preflightPdfJob, runPdfJob, runOwnedPdfWorkerJob, mergeSuccessfulPdfs, PdfJobValidationError, type PdfJobOptions } from '../src/job';

const fontBytes = new Uint8Array(readFileSync(new URL('../src/pdf/assets/NotoSans-Regular.ttf', import.meta.url)));
const names = ['Nguyễn Văn An', 'Trần Thị Bình', 'Lê Minh Châu'];
const columns = ['Tên', 'Mã', 'Email', 'Tên tệp'];
const records = names.map((name, i) => ({
  id: `profile-${i + 1}`,
  values: { Tên: name, Mã: String(i + 1).padStart(4, '0'), Email: `u${i + 1}@example.com`, 'Tên tệp': i === 1 ? 'hồ sơ' : 'Hồ sơ' },
}));

async function fixtureTemplate(): Promise<PdfTemplate> {
  const base = await PDFDocument.create();
  const page = base.addPage([420, 280]);
  page.drawText('CERTIFICATE', { x: 12, y: 256, size: 16 });
  let template = await createPdfTemplate(await base.save());
  template = await addPdfField(template, 'text');
  template = await addPdfField(template, 'text');
  template.schemas[0][0] = { ...template.schemas[0][0], name: 'full-name', required: true, width: 120, height: 10, position: { x: 10, y: 20 } };
  template.schemas[0][1] = { ...template.schemas[0][1], name: 'registration-id', required: true, width: 90, height: 10, position: { x: 10, y: 45 } };
  return template;
}
function fixtureData(): DataSet {
  return { columns: [...columns], rows: structuredClone(records), sourceName: 'synthetic.xlsx', sheetName: 'Data', warnings: [] };
}
const bindings: FieldBinding[] = [{ fieldId: 'full-name', column: 'Tên' }, { fieldId: 'registration-id', column: 'Mã' }];
async function fixtureJob(): Promise<PdfJobOptions> {
  return { data: fixtureData(), template: await fixtureTemplate(), bindings: structuredClone(bindings), filenameColumn: 'Tên tệp', fontBytes,
    email: { recipientColumn: 'Email', subjectTemplate: 'Giấy xác nhận {Tên}', bodyTemplate: 'Xin chào {{Tên}}!\nMã của bạn: {Mã}' } };
}
function extractText(pdf: Uint8Array): string {
  return (execFileSync('pdftotext', ['-layout', '-', '-'], { input: pdf, encoding: 'utf8' }) as string).normalize('NFC');
}
test('actual PDF + EML: 3 personalized records, independent PDF text extraction + MIME parse, byte-for-byte attachment comparison, ZIP mapping and print order', async () => {
  const request = await fixtureJob();
  // Deliberately reorder rows to prove mapping uses the row identity and values.
  request.data.rows.reverse();
  const order = structuredClone(request.data.rows);
  const preflight = await preflightPdfJob(request);
  assert.equal(preflight.valid, true);
  const progress: number[] = [];
  const report = await runPdfJob({ ...request, onProgress: p => {
    progress.push(p.completed);
    // Try changing the live UI state; the running job must use its captured snapshot.
    if (p.completed === 0) {
      request.data.rows[1].values.Tên = 'NOT IN THE JOB';
      request.data.rows[1].values.Email = 'wrong@example.com';
      request.email!.subjectTemplate = 'NOT IN THE JOB';
      request.template.schemas[0][0].name = 'wrong-schema-id';
    }
  } });
  assert.deepEqual(progress, [0, 1, 2, 3]);
  assert.deepEqual([report.total, report.succeeded, report.failed, report.cancelled], [3, 3, 0, 0]);
  assert.equal(new Set(report.results.map(result => result.filename.toLowerCase())).size, 3);
  for (const [i, result] of report.results.entries()) {
    const row = order[i];
    assert.equal(result.id, row.id);
    assert.ok(result.documents[0].filename.endsWith('.pdf'));
    assert.ok(result.eml?.filename.endsWith('.eml'));
    const pdf = result.documents[0].bytes;
    const extracted = extractText(pdf);
    assert.ok(extracted.includes(row.values.Tên), extracted);
    assert.ok(extracted.includes(row.values.Mã), extracted);
    for (const other of order.filter(candidate => candidate.id !== row.id)) assert.ok(!extracted.includes(other.values.Tên));
    const parsed = await PostalMime.parse(result.eml!.bytes);
    assert.deepEqual(parsed.to?.map(x => x.address), [row.values.Email]);
    assert.equal(parsed.headers.find(x => x.key === 'x-unsent')?.value, '1');
    assert.equal(parsed.subject, `Giấy xác nhận ${row.values.Tên}`);
    assert.equal(parsed.text?.replace(/\r\n/g, '\n').trim(), `Xin chào ${row.values.Tên}!\nMã của bạn: ${row.values.Mã}`);
    assert.equal(parsed.attachments.length, 1);
    assert.equal(parsed.attachments[0].filename, result.documents[0].filename);
    assert.deepEqual(new Uint8Array(parsed.attachments[0].content as ArrayBuffer), pdf);
  }
  const zipped = unzipSync(packageBatch(report));
  assert.equal(Object.keys(zipped).length, 8); // 3 PDF + 3 EML + CSV + JSON
  const manifest = JSON.parse(strFromU8(zipped['report.json']));
  assert.deepEqual(manifest.entries.map((entry: { id: string }) => entry.id), order.map(x => x.id));
  for (const [i, entry] of manifest.entries.entries()) {
    assert.deepEqual(zipped[entry.files[0].path], report.results[i].documents[0].bytes);
    assert.deepEqual(zipped[entry.files[1].path], report.results[i].eml!.bytes);
  }
  const merged = await mergeSuccessfulPdfs(report);
  assert.equal((await PDFDocument.load(merged)).getPageCount(), 3);
  const text = extractText(merged);
  const locations = order.map(row => text.indexOf(row.values.Tên as string));
  assert.ok(locations.every((location, i) => location >= 0 && (i === 0 || location > locations[i - 1])), text);
});

test('preflight rejects optional fields left unmapped, stale fields, and bad email tokens before generation', async () => {
  const options = await fixtureJob();
  options.template.schemas[0][1].required = false;
  options.bindings = [{ fieldId: 'full-name', column: 'Tên' }, { fieldId: 'obsolete', column: 'Mã' }];
  options.email!.subjectTemplate = '{missing-column}';
  const check = await preflightPdfJob(options);
  assert.equal(check.valid, false);
  for (const code of ['unmapped_pdf_field', 'stale_pdf_field', 'invalid_mail_template']) {
    assert.ok(check.issues.some(issue => issue.code === code), code);
  }
  let invoked = false;
  await assert.rejects(runPdfJob({ ...options, onProgress: () => { invoked = true; } }), error => error instanceof PdfJobValidationError && error.issues.length > 0);
  assert.equal(invoked, false);
});

test('preflight rejects substituted CRLF subject injection and missing required text before generation', async () => {
  const options = await fixtureJob();
  options.data.rows[1].values.Tên = 'X\r\nBcc: wrong@example.com';
  options.data.rows[2].values.Mã = '';
  const check = await preflightPdfJob(options);
  assert.equal(check.valid, false);
  assert.ok(check.issues.some(issue => issue.rowId === 'profile-2' && issue.code === 'invalid_mail_template'));
  assert.ok(check.issues.some(issue => issue.rowId === 'profile-3' && issue.code === 'empty_required'));
});

test('a PDF rendering/overflow error leaves no partial document or EML but retains other records', async () => {
  const options = await fixtureJob();
  options.data.rows[1].values.Tên = 'a'.repeat(4000);
  options.email = undefined;
  const result = await runPdfJob(options);
  assert.deepEqual(result.results.map(row => row.status), ['success', 'failed', 'success']);
  assert.equal(result.results[1].documents.length, 0);
  assert.equal(result.results[1].eml, undefined);
  assert.match(result.results[1].error!, /tràn khung|không vừa/i);
  const merged = await mergeSuccessfulPdfs(result);
  assert.equal((await PDFDocument.load(merged)).getPageCount(), 2);
  const zipped = unzipSync(packageBatch(result));
  assert.equal(Object.keys(zipped).length, 4); // two successful PDFs plus two reports
});

test('safe output names preserve intended suffix even with unicode limits and dangerous platform names', () => {
  assert.equal(jobOutputName('example.pdf', 'pdf'), 'example.pdf');
  assert.equal(jobOutputName('.private', 'eml'), 'private.eml');
  assert.equal(jobOutputName('CON.pdf', 'pdf'), '_CON.pdf');
  assert.equal(jobOutputName('ＣＯＮ', 'pdf'), '_ＣＯＮ.pdf');
  const long = jobOutputName('ệ'.repeat(150), 'pdf');
  assert.ok(long.endsWith('.pdf'));
  assert.ok(new TextEncoder().encode(long).byteLength <= 120);
});

test('printing includes only successful PDFs, skips DOCX, rejects invalid PDF or empty PDF set', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  const content = await pdf.save();
  const report: BatchReport = {
    results: [{ id: 'r1', filename: 'A', status: 'success', documents: [
      { filename: 'one.pdf', mimeType: 'application/pdf', bytes: content },
      { filename: 'two.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: new Uint8Array([80, 75]) },
    ] }], total: 1, completed: 1, succeeded: 1, failed: 0, cancelled: 0, aborted: false,
  };
  assert.equal((await PDFDocument.load(await mergeSuccessfulPdfs(report))).getPageCount(), 1);
  const docxOnly = structuredClone(report);
  docxOnly.results[0].documents.shift();
  await assert.rejects(mergeSuccessfulPdfs(docxOnly), /Không có PDF/);
  const corrupted = structuredClone(report);
  corrupted.results[0].documents[0].bytes = new Uint8Array([1, 2, 3]);
  await assert.rejects(mergeSuccessfulPdfs(corrupted), /PDF không hợp lệ/);
});

test('PDF EML-only: common and selected-group attachments follow row IDs, exact bytes, no independent PDF output', async () => {
  const request = await fixtureJob();
  request.data.rows.reverse();
  const common = new Uint8Array(new TextEncoder().encode('Hướng dẫn chung'));
  const group = new Uint8Array(new TextEncoder().encode('Chỉ hồ sơ 2'));
  request.email!.documentsOutput = 'eml-only';
  request.email!.attachmentRules = [
    { id: 'everyone', scope: 'all', files: [{ filename: 'Hướng dẫn.txt', mimeType: 'text/plain', bytes: common }] },
    { id: 'limited', scope: 'selected', rowIds: ['profile-2'], files: [{ filename: 'Riêng.txt', mimeType: 'text/plain', bytes: group }] },
  ];
  assert.equal((await preflightPdfJob(request)).valid, true);
  const result = await runPdfJob({
    ...request, onProgress: p => { if (p.completed === 0) { common.fill(0); group.fill(0); } },
  });
  assert.deepEqual([result.succeeded, result.failed], [3, 0]);
  for (const row of result.results) {
    assert.equal(row.emlOnly, true);
    assert.deepEqual(row.documents, []);
    const parsed = await PostalMime.parse(row.eml!.bytes);
    const expected = request.data.rows.find(data => data.id === row.id)!;
    assert.equal(parsed.to?.[0].address, expected.values.Email);
    assert.equal(parsed.attachments.length, row.id === 'profile-2' ? 3 : 2);
    assert.ok(parsed.attachments[0].filename?.endsWith('.pdf'));
    assert.ok(extractText(new Uint8Array(parsed.attachments[0].content as ArrayBuffer)).includes(expected.values.Tên));
    assert.equal(parsed.attachments[1].filename, 'Hướng dẫn.txt');
    assert.equal(new TextDecoder().decode(new Uint8Array(parsed.attachments[1].content as ArrayBuffer)), 'Hướng dẫn chung');
    if (row.id === 'profile-2') {
      assert.equal(parsed.attachments[2].filename, 'Riêng.txt');
      assert.equal(new TextDecoder().decode(new Uint8Array(parsed.attachments[2].content as ArrayBuffer)), 'Chỉ hồ sơ 2');
    }
  }
  const zipped = unzipSync(packageBatch(result));
  assert.equal(Object.keys(zipped).length, 5);
  assert.equal(Object.keys(zipped).filter(name => name.endsWith('.pdf')).length, 0);
  const manifest = JSON.parse(strFromU8(zipped['report.json']));
  for (const entry of manifest.entries) {
    assert.equal(entry.outputMode, 'eml-only');
    assert.equal(entry.files.length, 1);
    assert.ok(entry.files[0].path.endsWith('.eml'));
  }
  assert.match(strFromU8(zipped['report.csv']), /eml-only/);
  await assert.rejects(mergeSuccessfulPdfs(result), /Không có PDF/);
});

test('attachments preflight uses exact suffixed generated name, stops stale rules and estimated budget conflicts', async () => {
  const options = await fixtureJob();
  // Row 2 receives a case-insensitively duplicated folder name; its generated name uses suffix (2).
  options.email!.attachmentRules = [{ id: 'collision', scope: 'selected', rowIds: ['profile-2'],
    files: [{ filename: 'hồ sơ (2).pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('%PDF-fake') }] }];
  const collision = await preflightPdfJob(options);
  assert.equal(collision.valid, false);
  assert.ok(collision.issues.some(issue => issue.rowId === 'profile-2' && issue.code === 'invalid_row_attachments'));
  let started = false;
  await assert.rejects(runPdfJob({ ...options, onProgress: () => { started = true; } }), PdfJobValidationError);
  assert.equal(started, false);
  const staticFile = { filename: 'common.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('small text') };
  options.email!.attachmentRules = [{ id: 'stale', scope: 'selected', rowIds: ['removed-id'], files: [staticFile] }];
  const stale = await preflightPdfJob(options);
  assert.ok(stale.issues.some(issue => issue.code === 'invalid_attachment_rules'));
  options.email!.attachmentRules = [{ id: 'budget', scope: 'all', files: [staticFile] }];
  const budget = await preflightPdfJob({ ...options, maxOutputBytes: 10 });
  assert.ok(budget.issues.some(issue => issue.code === 'attachment_batch_budget'));
});

test('V2.3 dedicated PDF worker consumes its own cloned request with same output',async()=>{
 const original=await fixtureJob();original.data.rows=original.data.rows.slice(0,2);
 const owned=structuredClone(original);
 const report=await runOwnedPdfWorkerJob(owned);
 assert.equal(report.succeeded,2);
 assert.match(extractText(report.results[0].documents[0].bytes),/Nguyễn Văn An/);
 assert.equal(original.data.rows[0].values.Tên,'Nguyễn Văn An');
 assert.ok(original.fontBytes!.byteLength);
});
