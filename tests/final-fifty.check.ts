/**
 * Single final acceptance run (NOT part of npm test): 25 PDF + 25 DOCX records.
 * Synthetic data only, 2 modest synthetic office-style attachments, no sends/network/real accounts.
 * Run exactly once when the release owner authorizes:
 *   node --import tsx tests/final-fifty.check.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as XLSX from 'xlsx';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { PDFDocument } from '@pdfme/pdf-lib';
import PostalMime from 'postal-mime';
import type { Attachment, DataSet, FieldBinding } from '../src/contracts';
import { parseData, packageBatch, type BatchReport } from '../src/batch';
import { createPdfTemplate, addPdfField } from '../src/pdf/engine';
import { runPdfJob, type PdfEmailOptions } from '../src/job';
import { readDocxTemplate, markDocxRange, type DocxField } from '../src/docx';
import { runDocxJob } from '../src/docx/job';

const N = 25;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const font = new Uint8Array(readFileSync(new URL('../src/pdf/assets/NotoSans-Regular.ttf', import.meta.url)));
const names = ['Nguyễn Thị Ánh', 'Trần Văn Bình', 'Lê Minh Châu', 'Phạm Gia Hân', 'Đỗ Hải Đăng'];
const rowName = (index: number) => `${names[index % names.length]} ${String(index + 1).padStart(2, '0')}`;
const code = (index: number, offset = 0) => String(index + 1 + offset).padStart(5, '0');
const subjectTemplate = 'Hồ sơ {Tên} · {Mã}';
const bodyTemplate = 'Kính gửi {Tên},\nMã hồ sơ của bạn: {Mã}.\nTệp được chuẩn bị thủ công; chưa gửi.';
const common: Attachment = { filename: 'Hướng dẫn.txt', mimeType: 'text/plain', bytes: strToU8(['HƯỚNG DẪN NỘP HỒ SƠ (DỮ LIỆU MẪU)',...Array.from({length:60},(_,i)=>'Mục '+(i+1)+': Kiểm tra tên, mã hồ sơ, tài liệu đính kèm và ngày hẹn trước khi gửi. Không dùng thông tin cá nhân thật.')].join('\n')) };
const grouped: Attachment = { filename: 'Lịch hẹn.csv', mimeType: 'text/csv', bytes: strToU8(['Ngày,Nội dung',...Array.from({length:15},(_,i)=>String(i+1).padStart(2,'0')+'/01/2027,Lịch hẹn mẫu - nhóm A')].join('\n')) };
const expectedCommonHash = sha(common.bytes);
const expectedGroupedHash = sha(grouped.bytes);
const messageIds = new Set<string>();
const documentHashes = new Set<string>();
const resultCounts = { pdf: 0, docx: 0, eml: 0, staticOccurrences: 0, zipEntries: 0 };

function buildData(kind: 'pdf' | 'docx'): { data: DataSet; source: Uint8Array } {
  if (kind === 'pdf') {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Tên', 'Mã', 'Email', 'Tên tệp'],
      ...Array.from({ length: N }, (_, i) => [rowName(i), i + 1, `pdf${i + 1}@example.invalid`, i % 2 ? 'hồ sơ' : 'Hồ sơ']),
    ]);
    for (let i = 0; i < N; i++) sheet[`B${i + 2}`].z = '00000';
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Hồ sơ PDF');
    const bytes = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true }));
    const data = parseData(bytes, 'synthetic-pdf.xlsx');
    assert.equal(data.rows.length, N);
    for (const [i, row] of data.rows.entries()) {
      assert.equal(row.values.Tên, rowName(i));
      assert.equal(row.values.Mã, code(i));
    }
    data.rows.reverse();
    return { data, source: bytes };
  }
  const bytes = strToU8(['Tên,Mã,Email,Tên tệp', ...Array.from({ length: N }, (_, i) =>
    `${rowName(i + N)},${code(i, N)},docx${i + 1}@example.invalid,${i % 2 ? 'hỒ SƠ' : 'Hồ sơ'}`)].join('\r\n'));
  const data = parseData(bytes, 'synthetic-docx.csv');
  assert.equal(data.rows.length, N);
  for (const [i, row] of data.rows.entries()) {
    assert.equal(row.values.Tên, rowName(i + N));
    assert.equal(row.values.Mã, code(i, N));
  }
  data.rows.reverse();
  return { data, source: bytes };
}
function emailOptions(data: DataSet, emlOnly: boolean): { email: PdfEmailOptions; selected: Set<string> } {
  const selected = new Set(data.rows.filter((_, i) => i % 5 === 0).map(row => row.id));
  return {
    selected,
    email: {
      recipientColumn: 'Email',
      subjectTemplate,
      bodyTemplate,
      documentsOutput: emlOnly ? 'eml-only' : 'with-eml',
      attachmentRules: [
        { id: 'all', scope: 'all', files: [common] },
        { id: 'selected', scope: 'selected', rowIds: [...selected], files: [grouped] },
      ],
    },
  };
}
function extractText(bytes: Uint8Array): string {
  return execFileSync('pdftotext', ['-layout', '-', '-'], { input: bytes, encoding: 'utf8' }).normalize('NFC');
}
function verifyArchiveManifest(
  report: BatchReport,
  data: DataSet,
  emlOnly: boolean,
  archive: Record<string, Uint8Array>,
) {
  assert.deepEqual([report.total, report.completed, report.succeeded, report.failed, report.cancelled], [N, N, N, 0, 0]);
  assert.equal(report.aborted, false);
  const folders = report.results.map(row => row.filename.normalize('NFKC').toLowerCase());
  assert.equal(new Set(folders).size, N);
  assert.deepEqual(report.results.map(row => row.id), data.rows.map(row => row.id));
  const manifest = JSON.parse(strFromU8(archive['report.json']));
  assert.equal(manifest.total, N);
  assert.equal(manifest.succeeded, N);
  assert.equal(manifest.entries.length, N);
  assert.equal(Object.keys(archive).length, N * (emlOnly ? 1 : 2) + 2);
  const paths = new Set<string>();
  for (let i = 0; i < N; i++) {
    const row = report.results[i];
    const entry = manifest.entries[i];
    assert.equal(entry.id, data.rows[i].id);
    assert.equal(entry.folder, row.filename);
    assert.equal(entry.status, 'success');
    assert.equal(entry.outputMode, emlOnly ? 'eml-only' : 'with-eml');
    assert.equal(entry.files.length, emlOnly ? 1 : 2);
    const output = [...row.documents, row.eml!];
    for (let j = 0; j < entry.files.length; j++) {
      const path = `${row.filename}/${output[j].filename}`;
      assert.equal(entry.files[j].path, path);
      assert.equal(entry.files[j].bytes, output[j].bytes.length);
      assert.equal(entry.files[j].mimeType, output[j].mimeType);
      assert.ok(!paths.has(path), path);
      paths.add(path);
      assert.equal(sha(archive[path]), sha(output[j].bytes));
    }
  }
  assert.match(strFromU8(archive['report.csv']), emlOnly ? /eml-only/ : /with-eml/);
}
async function verifyEmailAndGenerated(
  report: BatchReport,
  data: DataSet,
  selected: Set<string>,
  archive: Record<string, Uint8Array>,
  kind: 'pdf' | 'docx',
  emlOnly: boolean,
): Promise<void> {
  for (const [i, row] of report.results.entries()) {
    const source = data.rows[i];
    assert.equal(row.id, source.id);
    assert.equal(row.emlOnly === true, emlOnly);
    assert.equal(row.documents.length, emlOnly ? 0 : 1);
    const archivedEmail = archive[`${row.filename}/${row.eml!.filename}`];
    // Read the final ZIP output, not the in-memory callback intermediate.
    const parsed = await PostalMime.parse(archivedEmail);
    assert.ok(parsed.messageId && !messageIds.has(parsed.messageId));
    messageIds.add(parsed.messageId!);
    assert.deepEqual(parsed.to?.map(item => item.address), [source.values.Email]);
    assert.equal(parsed.from, undefined);
    assert.equal(parsed.headers.find(header => header.key === 'x-unsent')?.value, '1');
    assert.equal(parsed.subject, `Hồ sơ ${source.values.Tên} · ${source.values.Mã}`);
    const expectedBody = `Kính gửi ${source.values.Tên},\nMã hồ sơ của bạn: ${source.values.Mã}.\nTệp được chuẩn bị thủ công; chưa gửi.`;
    assert.equal(parsed.text?.replace(/\r\n/g, '\n'), expectedBody);
    assert.equal(parsed.attachments.length, selected.has(source.id) ? 3 : 2);
    const generated = parsed.attachments[0];
    assert.ok(generated.filename?.endsWith(`.${kind}`));
    const artifact = new Uint8Array(generated.content as ArrayBuffer);
    const hash = sha(artifact);
    assert.ok(!documentHashes.has(hash), `Repeated generated artifact for ${source.id}`);
    documentHashes.add(hash);
    if (kind === 'pdf') {
      assert.equal(generated.mimeType, 'application/pdf');
      assert.equal((await PDFDocument.load(artifact)).getPageCount(), 1);
      const text = extractText(artifact);
      assert.ok(text.includes(source.values.Tên) && text.includes(source.values.Mã), `PDF wrong row: ${source.id}: ${text}`);
      for (const other of data.rows.filter(item => item.id !== source.id)) {
        assert.ok(!text.includes(other.values.Tên), `PDF includes other person's name: ${source.id}`);
      }
      resultCounts.pdf++;
    } else {
      assert.equal(generated.mimeType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      const decoded = await readDocxTemplate(artifact);
      assert.equal(decoded.paragraphs[0].text, `Họ tên: ${source.values.Tên}`);
      assert.equal(decoded.paragraphs[1].text, `Mã: ${source.values.Mã}`);
      assert.equal(decoded.paragraphs[2].text, 'Không thay: ........');
      resultCounts.docx++;
    }
    if (!emlOnly) {
      const standalone = archive[`${row.filename}/${row.documents[0].filename}`];
      assert.equal(generated.filename, row.documents[0].filename);
      assert.equal(sha(standalone), hash); // exact generated document SHA matches its email attachment.
    } else {
      assert.ok(!Object.hasOwn(archive, `${row.filename}/${generated.filename}`));
    }
    assert.equal(parsed.attachments[1].filename, common.filename);
    assert.equal(sha(new Uint8Array(parsed.attachments[1].content as ArrayBuffer)), expectedCommonHash);
    resultCounts.staticOccurrences++;
    if (selected.has(source.id)) {
      assert.equal(parsed.attachments[2].filename, grouped.filename);
      assert.equal(sha(new Uint8Array(parsed.attachments[2].content as ArrayBuffer)), expectedGroupedHash);
      resultCounts.staticOccurrences++;
    } else {
      assert.ok(!parsed.attachments.some(attachment => attachment.filename === grouped.filename));
    }
    resultCounts.eml++;
  }
}
async function run() {
  const started=performance.now();
  let fetches = 0;
  const originalFetch = globalThis.fetch;
  // Tests provide font bytes and local source data; unexpected network access is a failure.
  globalThis.fetch = (async () => { fetches++; throw new Error('Network access prohibited during local fixture test'); }) as typeof fetch;
  try {
    const pdfData = buildData('pdf');
    const dataBefore = JSON.stringify(pdfData.data);
    const xlsxShaBefore = sha(pdfData.source);
    const base = await PDFDocument.create();
    const page = base.addPage([420, 280]);
    page.drawText('HEPI TEST / PDF', { x: 12, y: 252, size: 16 });
    const originalPdf = await base.save();
    const originalPdfHash = sha(originalPdf);
    let pdfTemplate = await createPdfTemplate(originalPdf);
    pdfTemplate = await addPdfField(pdfTemplate, 'text');
    pdfTemplate = await addPdfField(pdfTemplate, 'text');
    pdfTemplate.schemas[0][0] = { ...pdfTemplate.schemas[0][0], name: 'full-name', required: true, width: 120, height: 10, position: { x: 10, y: 20 } };
    pdfTemplate.schemas[0][1] = { ...pdfTemplate.schemas[0][1], name: 'code', required: true, width: 90, height: 10, position: { x: 10, y: 45 } };
    const pdfTemplateBefore = JSON.stringify(pdfTemplate);
    const pdfBinding: FieldBinding[] = [{ fieldId: 'full-name', column: 'Tên' }, { fieldId: 'code', column: 'Mã' }];
    const pdfEmail = emailOptions(pdfData.data, true);
    const pdfProgress: number[] = [];
    const pdfReport = await runPdfJob({
      data: pdfData.data, template: pdfTemplate, bindings: pdfBinding, filenameColumn: 'Tên tệp',
      email: pdfEmail.email, fontBytes: font, onProgress: progress => pdfProgress.push(progress.completed),
    });
    assert.deepEqual(pdfProgress, Array.from({ length: N + 1 }, (_, i) => i));
    const pdfZip = unzipSync(packageBatch(pdfReport));
    resultCounts.zipEntries += Object.keys(pdfZip).length;
    verifyArchiveManifest(pdfReport, pdfData.data, true, pdfZip);
    await verifyEmailAndGenerated(pdfReport, pdfData.data, pdfEmail.selected, pdfZip, 'pdf', true);
    assert.equal(JSON.stringify(pdfData.data), dataBefore);
    assert.equal(JSON.stringify(pdfTemplate), pdfTemplateBefore);
    assert.equal(sha(pdfData.source), xlsxShaBefore);
    assert.equal(sha(originalPdf), originalPdfHash);

    const docxData = buildData('docx');
    const docxDataBefore = JSON.stringify(docxData.data);
    const csvHashBefore = sha(docxData.source);
    const sourceDocx = zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Họ tên: {name}</w:t></w:r></w:p><w:p><w:r><w:t>Mã: ....</w:t></w:r><w:r><w:t>....</w:t></w:r></w:p><w:p><w:r><w:t>Không thay: ........</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'),
    });
    const sourceDocxHash = sha(sourceDocx);
    const docxTemplate = await readDocxTemplate(sourceDocx);
    const manualParagraph = docxTemplate.paragraphs[1];
    const start = manualParagraph.text.indexOf('........');
    assert.ok(start >= 0);
    const manual = markDocxRange(docxTemplate, manualParagraph.id, start, start + 8, 'Mã');
    const fields: DocxField[] = [...docxTemplate.fields, manual];
    const fieldsBefore = JSON.stringify(fields);
    const docxBinding = fields.map(field => ({ fieldId: field.id, column: field.id === manual.id ? 'Mã' : 'Tên' }));
    const docxEmail = emailOptions(docxData.data, false);
    const docxProgress: number[] = [];
    const docxReport = await runDocxJob({
      data: docxData.data, sourceBytes: sourceDocx, template: docxTemplate, fields, bindings: docxBinding,
      filenameColumn: 'Tên tệp', email: docxEmail.email, onProgress: progress => docxProgress.push(progress.completed),
    });
    assert.deepEqual(docxProgress, Array.from({ length: N + 1 }, (_, i) => i));
    const docxZip = unzipSync(packageBatch(docxReport));
    resultCounts.zipEntries += Object.keys(docxZip).length;
    verifyArchiveManifest(docxReport, docxData.data, false, docxZip);
    await verifyEmailAndGenerated(docxReport, docxData.data, docxEmail.selected, docxZip, 'docx', false);
    assert.equal(JSON.stringify(docxData.data), docxDataBefore);
    assert.equal(JSON.stringify(fields), fieldsBefore);
    assert.equal(sha(docxData.source), csvHashBefore);
    assert.equal(sha(sourceDocx), sourceDocxHash);
    assert.equal(sha(common.bytes), expectedCommonHash);
    assert.equal(sha(grouped.bytes), expectedGroupedHash);
    assert.equal(messageIds.size, N * 2);
    assert.equal(documentHashes.size, N * 2);
    assert.equal(fetches, 0);
    assert.deepEqual(resultCounts, { pdf: 25, docx: 25, eml: 50, staticOccurrences: 60, zipEntries: 79 });
    console.log(JSON.stringify({
      status: 'pass', elapsedMs: Math.round(performance.now()-started), processPeakRssKiB:process.resourceUsage().maxRSS, totalRows: N * 2, ...resultCounts, uniqueMessageIds: messageIds.size,
      uniqueGeneratedArtifacts: documentHashes.size, sourceImmutability: true, networkFetches: fetches,
      modes: { pdf: 'eml-only', docx: 'with-eml' }, attachmentSourceBytes: { common: common.bytes.length, group: grouped.bytes.length }, actualEmailSends: 0,
    }, null, 2));
  } finally { globalThis.fetch = originalFetch; }
}
await run();
