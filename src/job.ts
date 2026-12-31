import { PDFDocument } from '@pdfme/pdf-lib';
import type { Attachment, DataSet, FieldBinding } from './contracts';
import {
  type BatchIssue,
  type BatchProgress,
  type BatchReport,
  type PreflightReport,
  allocateBatchFolders,
  MAX_BATCH_OUTPUT_BYTES,
  mapFields,
  preflight,
  runBatch,
  safeFilename,
  substituteTokens,
} from './batch';
import { buildEml, normalizeEmailAddress, validateEmlFilename } from './mail';
import { prepareAttachmentRules, type AttachmentPlan, type AttachmentRule } from './mail/attachment-rules';
import {missingExtraAttachments} from './preflight-fixes';
import { generatePdf, getPdfFields, validatePdfTemplate, type PdfTemplate } from './pdf/engine';

export type PdfEmailOptions = {
  recipientColumn: string;
  sender?: string;
  subjectTemplate: string;
  bodyTemplate: string;
  attachmentRules?: readonly AttachmentRule[];
  requireExtraAttachment?: boolean;
  /** Both outputs by default; EML-only embeds the generated document but omits its standalone file. */
  documentsOutput?: 'with-eml' | 'eml-only';
};
export type PdfJobOptions = {
  data: DataSet;
  template: PdfTemplate;
  bindings: FieldBinding[];
  filenameColumn?: string;
  email?: PdfEmailOptions;
  signal?: AbortSignal;
  onProgress?: (progress: BatchProgress) => void;
  /** Optional local font bytes for deterministic Node tests; use bundled font in browsers. */
  fontBytes?: Uint8Array;
  maxOutputBytes?: number;
  maxSourceBytes?: number;
};

export class PdfJobValidationError extends Error {
  constructor(readonly issues: BatchIssue[]) {
    super(issues.filter(issue => issue.severity === 'error').map(issue => issue.rowId ? `${issue.rowId}: ${issue.message}` : issue.message).join(' | ') || 'Kiểm tra hồ sơ chưa đạt.');
    this.name = 'PdfJobValidationError';
  }
}

const encoder = new TextEncoder();
const own = (obj: object, key: string) => Object.hasOwn(obj, key);
const unsafeTextHeader = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const unsafeTextBody = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const noSurrogates = /[\uD800-\uDFFF]/gu;
function abort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Đã hủy thao tác.', 'AbortError');
}
function explanation(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function textValid(value: string, max: number, unsafe: RegExp): boolean {
  const bytes = encoder.encode(value);
  return bytes.byteLength <= max && new TextDecoder().decode(bytes) === value && !unsafe.test(value);
}

/** Names must satisfy both the local ZIP filename policy and the email MIME policy. */
export function jobOutputName(base: string, extension: 'pdf' | 'docx' | 'eml'): string {
  let normalized = safeFilename(base.replace(/\.(pdf|docx|eml)$/i, ''), 'Ho-so')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '_').replace(noSurrogates, '_')
    .replace(/^\.+/, '').trim();
  normalized = safeFilename(normalized, 'Ho-so');
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(normalized.normalize('NFKC').split('.')[0].trim())) {
    normalized = '_' + normalized;
  }
  const suffix = `.${extension}`;
  let stem = '', byteLength = suffix.length;
  for (const char of normalized) {
    const size = encoder.encode(char).byteLength;
    if (byteLength + size > 120) break;
    byteLength += size;
    stem += char;
  }
  const name = (stem.replace(/[. ]+$/g, '') || 'Ho-so') + suffix;
  // Fail closed, even if an incompatible name policy is changed in a later version.
  if (safeFilename(name) !== name) throw new Error('Không tạo được tên tệp an toàn.');
  validateEmlFilename(name);
  return name;
}

type JobAttachmentOptions = {
  data: DataSet;
  filenameColumn?: string;
  email?: PdfEmailOptions;
  maxOutputBytes?: number;
  maxSourceBytes?: number;
  signal?: AbortSignal;
};
export type JobAttachments = { plan?: AttachmentPlan; issues: BatchIssue[] };
/** One prepared plan per job; static payloads are referenced, never copied for every row. */
export function prepareJobAttachmentPlan(options: JobAttachmentOptions, extension: 'pdf' | 'docx'): JobAttachments {
  if (!options.email) return { issues: [] };
  const issues: BatchIssue[] = [];
  const error = (code: string, message: string, rowId?: string) =>
    issues.push({ severity: 'error', code, message, ...(rowId ? { rowId } : {}) });
  const warn = (message: string, rowId?: string) =>
    issues.push({ severity: 'warning', code: 'attachment_estimate', message, ...(rowId ? { rowId } : {}) });
  const { email } = options;
  issues.push(...missingExtraAttachments(options.data.rows,email.attachmentRules??[],!!email.requireExtraAttachment));
  if (email.documentsOutput !== undefined && email.documentsOutput !== 'with-eml' && email.documentsOutput !== 'eml-only') {
    error('invalid_output_mode', 'Chế độ xuất email không hợp lệ.');
    return { issues };
  }
  const maxOutput = options.maxOutputBytes ?? MAX_BATCH_OUTPUT_BYTES;
  if (!Number.isSafeInteger(maxOutput) || maxOutput < 1) {
    error('invalid_output_budget', 'Giới hạn tổng tệp đầu ra không hợp lệ.');
    return { issues };
  }
  let plan: AttachmentPlan;
  let folders: Map<string, string>;
  try {
    plan = prepareAttachmentRules(email.attachmentRules ?? [], options.data.rows.map(row => row.id),options.maxSourceBytes);
    folders = allocateBatchFolders(options.data.rows, options.filenameColumn);
  } catch (cause) {
    error('invalid_attachment_rules', explanation(cause));
    return { issues };
  }
  for (const warning of plan.warnings) warn(warning);
  if (plan.summary.estimatedExtraEmlBytes >= maxOutput) {
    error('attachment_batch_budget', 'Chỉ phần tệp đính kèm bổ sung đã ước tính đạt hoặc vượt giới hạn tổng tệp đầu ra. Hãy chia đợt nhỏ hơn.');
  }
  if (plan.summary.fileCount > 0) warn('Kích thước tài liệu cá nhân hóa chưa biết; sẽ kiểm tra lại tổng đính kèm trước khi xuất.');
  for (const row of options.data.rows) {
    abort(options.signal);
    try {
      const estimate = plan.estimateRow(row.id, [{ filename: jobOutputName(folders.get(row.id)!, extension) }]);
      // The generated size will always be unknown at this stage. Show that once, not once per row.
      for (const warning of estimate.warnings) if (!warning.startsWith('Kích thước tài liệu tạo ra chưa biết')) warn(warning, row.id);
    } catch (cause) {
      error('invalid_row_attachments', explanation(cause), row.id);
    }
  }
  return { plan, issues };
}

function snapshotJob(options: PdfJobOptions): PdfJobOptions {
  // Never let UI edits during an asynchronous job switch a particular attachment to a different row.
  const data = structuredClone(options.data);
  const template = structuredClone(options.template);
  const bindings = structuredClone(options.bindings);
  const email = options.email ? structuredClone(options.email) : undefined;
  return { ...options, data, template, bindings, email, fontBytes: options.fontBytes ? Uint8Array.from(options.fontBytes) : undefined };
}

/**
 * Structural and data preflight. Every editable PDF field must map to exactly one existing column.
 * A mapped optional field may be blank; required schema fields must be nonblank.
 * Actual glyph/geometry/overflow checks run in the PDF engine during generation.
 */
type PreparedPdfJob = { audit: PreflightReport; attachmentPlan?: AttachmentPlan };
async function preparePdfJob(options: PdfJobOptions): Promise<PreparedPdfJob> {
  abort(options.signal);
  const issues: BatchIssue[] = [];
  const error = (code: string, message: string, rowId?: string, fieldId?: string) => {
    issues.push({ severity: 'error', code, message, ...(rowId ? { rowId } : {}), ...(fieldId ? { fieldId } : {}) });
  };
  const templateIssues = await validatePdfTemplate(options.template);
  for (const issue of templateIssues) issues.push({ severity: issue.severity, code: issue.code,
    message: issue.message, ...(issue.fieldId ? { fieldId: issue.fieldId } : {}) });
  abort(options.signal);
  if (templateIssues.some(issue => issue.severity === 'error')) return { audit: { valid: false, issues } };
  const fields = getPdfFields(options.template);
  const expected = new Set(fields.map(field => field.id));
  const bound = new Set(options.bindings.map(binding => binding.fieldId));
  for (const field of fields) if (!bound.has(field.id)) error('unmapped_pdf_field', `Trường "${field.label}" chưa được liên kết.`, undefined, field.id);
  for (const binding of options.bindings) if (!expected.has(binding.fieldId)) error('stale_pdf_field', `Trường "${binding.fieldId}" không còn trong mẫu.`, undefined, binding.fieldId);

  const audit = preflight(options.data, options.bindings, {
    requiredFieldIds: fields.filter(field => field.required).map(field => field.id),
    filenameColumn: options.filenameColumn,
    recipientColumn: options.email?.recipientColumn,
  });
  issues.push(...audit.issues);
  if (options.email) {
    const email = options.email;
    if (!email.recipientColumn.trim()) error('missing_recipient_column', 'Chưa chọn cột email.');
    if (email.sender !== undefined && email.sender !== '') {
      try { normalizeEmailAddress(email.sender, 'Người gửi'); }
      catch (cause) { error('invalid_sender', explanation(cause)); }
    }
    if (!email.subjectTemplate.trim()) error('missing_subject', 'Tiêu đề email không được để trống.');
    // Check each selected row, not just the first row: substitutions can introduce invalid headers.
    for (const row of options.data.rows) {
      abort(options.signal);
      try {
        if (!own(row.values, email.recipientColumn)) throw new Error('Không tìm thấy địa chỉ email của hồ sơ.');
        normalizeEmailAddress(row.values[email.recipientColumn], 'Người nhận');
      } catch (cause) {
        // The data preflight reports a recipient error already where possible.
        if (!issues.some(issue => issue.rowId === row.id && issue.code === 'invalid_email')) error('invalid_email', explanation(cause), row.id);
      }
      try {
        const subject = substituteTokens(email.subjectTemplate, row);
        if (!subject.trim() || !textValid(subject.replace(/[\u200c\u200d]/g, ''), 2048, unsafeTextHeader) || encoder.encode(subject).byteLength > 2048) {
          throw new Error('Tiêu đề email rỗng, quá dài hoặc chứa ký tự không hợp lệ.');
        }
        const body = substituteTokens(email.bodyTemplate, row);
        if (!textValid(body, 512 * 1024, unsafeTextBody)) throw new Error('Nội dung email quá dài hoặc chứa ký tự không hợp lệ.');
      } catch (cause) { error('invalid_mail_template', explanation(cause), row.id); }
    }
  }
  const attachments = prepareJobAttachmentPlan(options, 'pdf');
  issues.push(...attachments.issues);
  return { audit: { valid: !issues.some(issue => issue.severity === 'error'), issues }, attachmentPlan: attachments.plan };
}
export async function preflightPdfJob(options: PdfJobOptions): Promise<PreflightReport> {
  return preflightOwnedPdfJob(snapshotJob(options));
}
/** The caller has already captured the entire job in an immutable snapshot. */
export async function preflightOwnedPdfJob(options:PdfJobOptions):Promise<PreflightReport>{
  return (await preparePdfJob(options)).audit;
}

export async function runPdfJob(request: PdfJobOptions): Promise<BatchReport> {
  abort(request.signal);
  return runOwnedPdfWorkerJob(snapshotJob(request));
}

/** Only for a dedicated worker receiving its own structured-cloned start message. */
export async function runOwnedPdfWorkerJob(options: PdfJobOptions): Promise<BatchReport> {
  abort(options.signal);
  const prepared = await preparePdfJob(options);
  if (!prepared.audit.valid) throw new PdfJobValidationError(prepared.audit.issues);
  abort(options.signal);
  return runBatch({
    rows: options.data.rows,
    filenameColumn: options.filenameColumn,
    onProgress: options.onProgress,
    signal: options.signal,
    maxOutputBytes: options.maxOutputBytes,
    generate: async (row, filename, signal) => {
      abort(signal);
      const pdf: Attachment = {
        filename: jobOutputName(filename, 'pdf'), mimeType: 'application/pdf',
        bytes: await generatePdf(options.template, mapFields(row, options.bindings), { fontBytes: options.fontBytes, signal }),
      };
      abort(signal);
      if (!options.email) return { documents: [pdf] };
      const mail = options.email;
      const eml = await buildEml({
        recipient: normalizeEmailAddress(row.values[mail.recipientColumn], 'Người nhận'),
        sender: mail.sender || undefined,
        subject: substituteTokens(mail.subjectTemplate, row),
        body: substituteTokens(mail.bodyTemplate, row),
        attachments: prepared.attachmentPlan!.resolve(row.id, [pdf]),
      }, jobOutputName(filename, 'eml'));
      abort(signal);
      return mail.documentsOutput === 'eml-only' ? { documents: [], eml, emlOnly: true } : { documents: [pdf], eml };
    },
  });
}

export const MAX_MERGE_INPUT_BYTES = 64 * 1024 * 1024;
export const MAX_MERGE_PAGES = 600;

/** Printing export: merge only successful PDF artifacts, in report row and document order. */
export async function mergeSuccessfulPdfs(report: BatchReport, signal?: AbortSignal): Promise<Uint8Array> {
  abort(signal);
  if (!Array.isArray(report.results) || report.results.length !== report.total) throw new Error('Báo cáo lô không đầy đủ.');
  const seenIds = new Set<string>();
  const pdfs: Attachment[] = [];
  let inputBytes = 0;
  let successes = 0, failures = 0, cancellations = 0;
  for (const row of report.results) {
    if (seenIds.has(row.id) || !row.id) throw new Error('ID hồ sơ trong báo cáo trùng hoặc rỗng.');
    seenIds.add(row.id);
    if (row.status === 'failed' || row.status === 'cancelled') {
      if (row.status === 'failed') failures++; else cancellations++;
      if (row.documents.length || row.eml || row.emlOnly) throw new Error('Hồ sơ lỗi không được chứa tệp đầu ra.');
      continue;
    }
    if (row.status !== 'success') throw new Error('Trạng thái hồ sơ không hợp lệ.');
    successes++;
    if (row.emlOnly && (row.documents.length || !row.eml)) throw new Error('Chế độ email-only không khớp tệp xuất.');
    for (const file of row.documents) {
      const byMime = file.mimeType === 'application/pdf';
      const byName = /\.pdf$/i.test(file.filename);
      if (!byMime && !byName) continue; // No DOCX or EML conversion.
      if (!byMime || !byName || !(file.bytes instanceof Uint8Array) || file.bytes.byteLength < 5 ||
        !file.bytes.slice(0, 5).every((value, index) => value === [37, 80, 68, 70, 45][index])) {
        throw new Error(`Tệp PDF không hợp lệ: ${file.filename}`);
      }
      inputBytes += file.bytes.byteLength;
      if (inputBytes > MAX_MERGE_INPUT_BYTES) throw new Error('Tổng PDF lớn hơn 64 MiB. Hãy chia lô để in.');
      pdfs.push(file);
    }
  }
  if (successes !== report.succeeded || failures !== report.failed || cancellations !== report.cancelled || report.completed !== successes + failures) {
    throw new Error('Báo cáo lô không khớp số hồ sơ.');
  }
  if (!pdfs.length) throw new Error('Không có PDF thành công để gộp.');
  const output = await PDFDocument.create();
  let pages = 0;
  for (const pdf of pdfs) {
    abort(signal);
    let source: PDFDocument;
    try { source = await PDFDocument.load(pdf.bytes, { updateMetadata: false, throwOnInvalidObject: true }); }
    catch { throw new Error(`Không đọc được PDF: ${pdf.filename}`); }
    if (source.isEncrypted || !source.getPageCount()) throw new Error(`PDF bị mã hóa hoặc không có trang: ${pdf.filename}`);
    pages += source.getPageCount();
    if (pages > MAX_MERGE_PAGES) throw new Error('Quá 600 trang PDF. Hãy chia lô để in.');
    for (const page of await output.copyPages(source, source.getPageIndices())) output.addPage(page);
  }
  abort(signal);
  const merged = await output.save({ useObjectStreams: true, addDefaultPage: false });
  if (merged.length > MAX_MERGE_INPUT_BYTES) throw new Error('PDF gộp vượt 64 MiB. Hãy chia lô để in.');
  const checked = await PDFDocument.load(merged, { updateMetadata: false, throwOnInvalidObject: true });
  if (checked.getPageCount() !== pages) throw new Error('Số trang sau khi gộp không khớp.');
  abort(signal);
  return Uint8Array.from(merged);
}
