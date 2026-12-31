import {DESKTOP_BATCH_BYTES} from '../limits';
import * as XLSX from 'xlsx';
import { strToU8, zipSync } from 'fflate';
import type { Attachment, BatchRowResult, DataRow, DataSet, FieldBinding } from '../contracts';
import { validateXlsxContainer, XlsxContainerError } from './xlsx-guard';
export { validateXlsxContainer, XlsxContainerError } from './xlsx-guard';

export type ParseOptions = { sheetName?: string; headerRow?: number; range?: string; columns?: readonly string[] };
export type DataScope={sheetName:string;range:string;headerRow:number;columns:readonly string[]};
export type SourceColumn={letter:string;name:string;index:number;empty:boolean;duplicate:boolean};
export type WorkbookSource={sheets:readonly {name:string;range:string}[];describe:(o?:ParseOptions)=>{scope:DataScope;columns:SourceColumn[];rowCount:number};parse:(o?:ParseOptions)=>DataSet;defaultScope:(sheetName?:string)=>DataScope};
export type BatchIssue = {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  rowId?: string;
  fieldId?: string;
};
export type PreflightOptions = {
  requiredFieldIds?: readonly string[];
  recipientColumn?: string;
  filenameColumn?: string;
};
export type PreflightReport = { valid: boolean; issues: BatchIssue[] };
export type BatchStatus = 'success' | 'failed' | 'cancelled';
export type BatchResult = BatchRowResult & { status: BatchStatus; emlOnly?: true };
export type BatchReport = {
  results: BatchResult[];
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  aborted: boolean;
};
export type BatchProgress = Pick<BatchReport, 'total' | 'completed' | 'succeeded' | 'failed' | 'cancelled'> & { rowId?: string };
export type GenerateResult = { documents: Attachment[]; eml?: Attachment; emlOnly?: true };
export type BatchOptions = {
  rows: readonly DataRow[];
  generate: (row: DataRow, filename: string, signal?: AbortSignal) => Promise<GenerateResult>;
  filenameColumn?: string;
  /** Optional global folder roster, also used by staged V2. */
  allocatedFolders?: ReadonlyMap<string,string>;
  signal?: AbortSignal;
  onProgress?: (progress: BatchProgress) => void;
  maxOutputBytes?: number;
};

const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 512;
const MAX_CELLS = 1_000_000;
export const MAX_BATCH_OUTPUT_BYTES = DESKTOP_BATCH_BYTES;
const MAX_OUTPUT_BYTES = MAX_BATCH_OUTPUT_BYTES;
const own = (obj: Record<string, unknown>, key: string) => Object.hasOwn(obj, key);
const keyOf = (value: string) => value.normalize('NFKC').toLowerCase();

function openWorkbook(bytes: Uint8Array | ArrayBuffer, sourceName?: string) {
  if (bytes.byteLength < 1) throw new Error('Tệp dữ liệu trống.');
  if (bytes.byteLength > MAX_SOURCE_BYTES) throw new Error('Tệp dữ liệu vượt quá 25 MB.');
  try {
    // SheetJS guesses legacy codepages for a BOM-less CSV byte array. Decode UTF-8 first.
    const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const isZip = input[0] === 0x50 && input[1] === 0x4b;
    const isLegacy = input[0] === 0xd0 && input[1] === 0xcf;
    const isBinary = isZip || isLegacy;
    const csvInput = /\.csv$/i.test(sourceName ?? '') || (!/\.xls[xmb]?$/i.test(sourceName ?? '') && !isBinary);
    const opts = { raw: true, cellText: true, cellNF: true, cellFormula: true, cellDates: false, sheetStubs: true, bookVBA: false, bookFiles: false };
    if (csvInput) {
      const encoding = input[0] === 0xff && input[1] === 0xfe ? 'utf-16le' : input[0] === 0xfe && input[1] === 0xff ? 'utf-16be' : 'utf-8';
      let csv: string;
      try { csv = new TextDecoder(encoding, { fatal: true }).decode(input); }
      catch { throw new Error('CSV phải dùng mã hóa UTF-8 hoặc UTF-16.'); }
      if (csv.includes('\u0000')) throw new Error('CSV không phải tệp văn bản hợp lệ.');
      return XLSX.read(csv, { ...opts, type: 'string' });
    }
    if (!isZip || isLegacy) throw new XlsxContainerError('Chỉ hỗ trợ Excel .xlsx (không mã hóa) hoặc CSV.');
    validateXlsxContainer(input);
    return XLSX.read(bytes, { ...opts, type: 'array' });
  } catch (cause) {
    if (cause instanceof XlsxContainerError || (cause instanceof Error && cause.message.startsWith('CSV '))) throw cause;
    throw new Error('Không đọc được tệp Excel/CSV; vui lòng kiểm tra định dạng và nội dung.');
  }
}

export function listSheets(bytes: ArrayBuffer | Uint8Array): string[] {
  return [...openWorkbook(bytes).SheetNames];
}

function displayed(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.t === 'z' || cell.v === undefined || cell.v === null) return '';
  if (typeof cell.v === 'string' && cell.t === 's') return cell.v;
  return typeof cell.w === 'string' ? cell.w : String(XLSX.utils.format_cell(cell) ?? cell.v);
}

function nextUnique(value: string, used: Set<string>) {
  let candidate = value;
  let n = 2;
  while (used.has(keyOf(candidate))) candidate = `${value} (${n++})`;
  used.add(keyOf(candidate));
  return candidate;
}

/** Read once in memory; no source files or workbook are persisted. */
export function openDataSource(bytes: Uint8Array | ArrayBuffer, sourceName = 'Dữ liệu'):WorkbookSource {
  const inputBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // A mislabeled/truncated OOXML workbook must not fall back to the CSV reader.
  if (/\.xlsx$/i.test(sourceName) && !(inputBytes[0] === 0x50 && inputBytes[1] === 0x4b)) {
    throw new Error('Tệp .xlsx không đúng định dạng Excel.');
  }
  if (/\.csv$/i.test(sourceName) && inputBytes[0] === 0x50 && inputBytes[1] === 0x4b) {
    throw new Error('Tệp .csv không đúng định dạng văn bản.');
  }
  const wb=openWorkbook(bytes,sourceName);
  const sheets=wb.SheetNames.map(name=>({name,range:wb.Sheets[name]?.['!ref']||''}));
  function defaultScope(sheetName=sheets.find(item=>!!item.range)?.name||sheets[0]?.name):DataScope {
    const sheet=sheets.find(item=>item.name===sheetName);
    if(!sheet)throw Error('Không tìm thấy sheet đã chọn.');
    const row=sheet.range?XLSX.utils.decode_range(sheet.range).s.r+1:1;
    return {sheetName:sheet.name,range:sheet.range,headerRow:row,columns:[]};
  }
  function describe(options:ParseOptions={}){
    const sheetName=options.sheetName??wb.SheetNames[0],ws=wb.Sheets[sheetName];
    if(!wb.SheetNames.includes(sheetName))throw Error('Không tìm thấy sheet đã chọn.');
    if(!ws?.['!ref'])throw Error('Sheet không có dữ liệu.');
    const usedRange=XLSX.utils.decode_range(ws['!ref']);
    const text=(options.range??ws['!ref']).trim().toUpperCase();
    if(!/^[A-Z]{1,3}[1-9][0-9]{0,6}:[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(text)&&!(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(text)))throw Error('Nhập phạm vi Excel hợp lệ, ví dụ A2:H40.');
    const range=XLSX.utils.decode_range(text);
    if(range.s.r>range.e.r||range.s.c>range.e.c||range.s.r<usedRange.s.r||range.s.c<usedRange.s.c||range.e.r>usedRange.e.r||range.e.c>usedRange.e.c)throw Error('Phạm vi nằm ngoài vùng dữ liệu '+ws['!ref']+' hoặc bị đảo.');
    const headerRow=options.headerRow??range.s.r+1;
    if(!Number.isInteger(headerRow)||headerRow-1<range.s.r||headerRow-1>range.e.r)throw Error('Hàng tiêu đề không nằm trong phạm vi dữ liệu.');
    if(range.e.c-range.s.c+1>MAX_COLUMNS)throw Error('Vùng vượt 512 cột; hãy chọn phạm vi hẹp hơn.');
    const used=new Set<string>(),columns:SourceColumn[]=[];
    for(let c=range.s.c;c<=range.e.c;c++){
     const letter=XLSX.utils.encode_col(c),raw=displayed(ws[XLSX.utils.encode_cell({r:headerRow-1,c})]).trim(),name=raw||'Cột '+letter,unique=nextUnique(name,used);
     columns.push({letter,name:unique,index:c,empty:!raw,duplicate:unique!==name});
    }
    const requested=options.columns===undefined?columns.map(c=>c.letter):[...options.columns];
    if(!requested.length||new Set(requested).size!==requested.length||requested.some(letter=>!columns.some(c=>c.letter===letter)))throw Error('Chọn ít nhất một cột hợp lệ trong phạm vi.');
    const selected=columns.filter(c=>requested.includes(c.letter));
    return {scope:{sheetName,range:XLSX.utils.encode_range(range),headerRow,columns:selected.map(c=>c.letter)},columns,rowCount:range.e.r-headerRow+1,range,ws,selected};
  }
  return {sheets,defaultScope,describe,parse(options={}){
    const {scope,range,ws,selected}=describe(options),headerRow=scope.headerRow,sheetName=scope.sheetName;
    const columnCount=selected.length,rowCount=range.e.r-headerRow+2;
    if(columnCount>MAX_COLUMNS||rowCount>MAX_ROWS||columnCount*rowCount>MAX_CELLS)throw Error('Vùng quá lớn: tối đa 20.000 hàng, 512 cột và 1.000.000 ô. Hãy thu hẹp hoặc bỏ cột không cần.');
  const warnings: string[] = [];
  const duplicateHeaders=selected.filter(c=>c.duplicate).length,emptyHeaders=selected.filter(c=>c.empty).length;
  let formulaErrors=0,formulaCells=0,links=0,blankRows=0,numericRisk=0;
  const columns=selected.map(c=>c.name);
  const rows: DataRow[] = [];
  // Row IDs refer to source sheet and worksheet row, never to display/sort/filter index.
  const sheetId = wb.SheetNames.indexOf(sheetName) + 1;
  for (let r = headerRow; r <= range.e.r; r++) {
    const values: Record<string, string> = Object.create(null);
    let any = false;
    for (const column of selected) {
      const cell = ws[XLSX.utils.encode_cell({ r, c:column.index })];
      const value = displayed(cell);
      if (cell?.f) formulaCells++;
      if (cell?.l) links++;
      if ((cell?.f && (cell.v === undefined || cell.t === 'z')) || cell?.t === 'e') formulaErrors++;
      if (cell?.t === 'n' && typeof cell.v === 'number' && Number.isInteger(cell.v) && Math.abs(cell.v) >= 1e15) numericRisk++;
      const hasData = Boolean(value.trim() || cell?.f);
      if (hasData) any = true;
      values[column.name] = cell?.t === 'e' ? '' : value;
    }
    if (any) rows.push({ id: `S${sheetId}-R${r + 1}`, values });
    else blankRows++;
  }
  if (emptyHeaders) warnings.push(`${emptyHeaders} tiêu đề trống được đặt tên theo cột.`);
  if (duplicateHeaders) warnings.push(`${duplicateHeaders} tiêu đề trùng được đánh số riêng; kiểm tra lại liên kết trường.`);
  if (blankRows) warnings.push(`${blankRows} hàng hoàn toàn trống trong các cột đang đọc không được đưa vào danh sách.`);
  if (formulaCells) warnings.push(`${formulaCells} ô công thức chỉ được đọc kết quả đã lưu; không tính lại công thức.`);
  if (links) warnings.push(`${links} ô có liên kết; chỉ giữ nội dung hiển thị, không mở liên kết.`);
  if (formulaErrors) warnings.push(`${formulaErrors} ô lỗi hoặc công thức chưa có kết quả; cần kiểm tra dữ liệu nguồn.`);
  if (numericRisk) warnings.push(`${numericRisk} ô số nguyên từ 16 chữ số: Excel có thể đã làm mất độ chính xác. Dùng kiểu Text cho mã dài.`);
  if (!rows.length) warnings.push('Không có dòng dữ liệu sau hàng tiêu đề.');
  return { columns, rows, sourceName, sheetName, warnings, headerRow,sourceRange:scope.range,sourceColumns:[...scope.columns] };
  }};
}

/** Interpret the sheet headerRow as an absolute one-based worksheet row. */
export function parseData(bytes: Uint8Array | ArrayBuffer, sourceName = 'Dữ liệu', options: ParseOptions = {}): DataSet {
  return openDataSource(bytes,sourceName).parse(options);
}

export async function readDataFile(file: Blob & { name?: string }, options: ParseOptions = {}): Promise<DataSet> {
  if (file.size > MAX_SOURCE_BYTES) throw new Error('Tệp dữ liệu vượt quá 25 MB.');
  return parseData(await file.arrayBuffer(), file.name ?? 'Dữ liệu', options);
}

/** Field keys remain explicit, and null-prototype objects protect arbitrary headers like __proto__. */
export function mapFields(row: DataRow, bindings: readonly FieldBinding[]): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const binding of bindings) {
    if (!binding.fieldId.trim()) throw new Error('ID trường dữ liệu rỗng.');
    if (own(result, binding.fieldId)) throw new Error(`Trường được liên kết nhiều lần: ${binding.fieldId}`);
    if (!own(row.values, binding.column)) throw new Error(`Không tìm thấy cột "${binding.column}" ở ${row.id}.`);
    result[binding.fieldId] = row.values[binding.column];
  }
  return result;
}

export function isValidEmail(value: string): boolean {
  if (/[\r\n\x00]/.test(value)) return false;
  const email = value.trim();
  return email.length <= 254 && /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(email)
    && email.split('@')[0].length <= 64 && !email.split('@')[0].startsWith('.') && !email.split('@')[0].endsWith('.') && !email.includes('..');
}

export function preflight(data: DataSet, bindings: readonly FieldBinding[], options: PreflightOptions = {}): PreflightReport {
  const issues: BatchIssue[] = [];
  const error = (code: string, message: string, rowId?: string, fieldId?: string) => issues.push({ severity: 'error', code, message, rowId, fieldId });
  const warn = (code: string, message: string, rowId?: string, fieldId?: string) => issues.push({ severity: 'warning', code, message, rowId, fieldId });
  const fields = new Map<string, string>();
  if (!data.rows.length) error('empty_rows', 'Chưa có dòng dữ liệu để tạo tài liệu.');
  const cols = new Set(data.columns);
  for (const binding of bindings) {
    if (!binding.fieldId.trim()) { error('empty_field_id', 'ID trường dữ liệu rỗng.'); continue; }
    if (fields.has(binding.fieldId)) { error('duplicate_binding', 'Trường được liên kết nhiều lần.', undefined, binding.fieldId); continue; }
    if (!cols.has(binding.column)) error('missing_column', `Không tìm thấy cột "${binding.column}".`, undefined, binding.fieldId);
    fields.set(binding.fieldId, binding.column);
  }
  const required = new Set(options.requiredFieldIds ?? fields.keys());
  for (const fieldId of required) {
    if (!fields.has(fieldId)) error('unbound_required', `Trường bắt buộc "${fieldId}" chưa được liên kết.`, undefined, fieldId);
  }
  if (options.recipientColumn !== undefined && !cols.has(options.recipientColumn)) error('missing_recipient_column', 'Cột email không tồn tại.');
  if (options.filenameColumn !== undefined && !cols.has(options.filenameColumn)) error('missing_filename_column', 'Cột tên tệp không tồn tại.');
  const ids = new Set<string>();
  const filenames = new Set<string>();
  for (const row of data.rows) {
    if (!row.id.trim() || ids.has(row.id)) error('duplicate_id', `ID hồ sơ rỗng hoặc trùng: ${row.id}`, row.id);
    ids.add(row.id);
    for (const [fieldId, col] of fields) {
      if (!own(row.values, col)) error('missing_value', `Dòng thiếu cột "${col}".`, row.id, fieldId);
      else if (required.has(fieldId) && !row.values[col].trim()) error('empty_required', `Thiếu dữ liệu bắt buộc ở cột "${col}".`, row.id, fieldId);
    }
    if (options.recipientColumn && cols.has(options.recipientColumn) && !isValidEmail(row.values[options.recipientColumn] ?? '')) {
      error('invalid_email', 'Địa chỉ email không hợp lệ.', row.id);
    }
    if (options.filenameColumn && cols.has(options.filenameColumn)) {
      const raw = row.values[options.filenameColumn] ?? '';
      if (!raw.trim()) warn('empty_filename', 'Tên tệp trống; dùng ID hồ sơ thay thế.', row.id);
      const k = keyOf(safeFilename(raw, row.id));
      if (filenames.has(k)) warn('duplicate_filename', 'Tên tệp trùng; tên thư mục sẽ được đánh số.', row.id);
      filenames.add(k);
    }
  }
  return { valid: !issues.some(issue => issue.severity === 'error'), issues };
}

function truncateUtf8(value: string, bytes = 120): string {
  const encoder = new TextEncoder();
  let result = '';
  let length = 0;
  for (const char of value) {
    const n = encoder.encode(char).length;
    if (length + n > bytes) break;
    result += char;
    length += n;
  }
  return result;
}
const unsafeName = /[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
const dosName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
function sanitizeName(value: string, maxBytes: number): string {
  let clean = value.normalize('NFC').replace(unsafeName, '_').trim().replace(/[. ]+$/g, '');
  clean = truncateUtf8(clean, maxBytes).replace(/[. ]+$/g, '');
  if (!clean || clean === '.' || clean === '..') return '';
  if (dosName.test(clean)) clean = `_${clean}`;
  return clean;
}
export function safeFilename(value: string, fallback = 'Ho-so'): string {
  return sanitizeName(value, 120) || sanitizeName(fallback, 120) || 'Ho-so';
}

/** Allocate a safe, unique per-row folder; reserving room for suffix prevents path-length problems. */
function uniqueFolder(name: string, used: Set<string>): string {
  const base = sanitizeName(name, 105) || 'Ho-so';
  return nextUnique(base, used);
}

/**
 * Canonical folder allocation shared by preflight and execution. Attachments can be
 * collision-checked against the exact generated document name, including row suffixes.
 */
export function allocateBatchFolders(rows: readonly DataRow[], filenameColumn?: string): Map<string, string> {
  const result = new Map<string, string>();
  const used = new Set<string>(['report.csv', 'report.json']);
  for (const row of rows) {
    if (!row.id.trim() || result.has(row.id)) throw new Error(`ID hồ sơ rỗng hoặc trùng: ${row.id}`);
    result.set(row.id, uniqueFolder(safeFilename(filenameColumn ? row.values[filenameColumn] ?? '' : row.id, row.id), used));
  }
  return result;
}

/** Simple literal token substitution from the row, with unknown tokens rejected instead of guessed. */
export function substituteTokens(template: string, row: DataRow): string {
  return template.replace(/\{\{([^{}]+)\}\}|\{([^{}]+)\}/g, (_match, double: string | undefined, single: string | undefined) => {
    const column = (double ?? single ?? '').trim();
    if (!own(row.values, column)) throw new Error(`Không tìm thấy cột "${column}" để điền nội dung.`);
    return row.values[column];
  });
}

function ensureAttachment(attachment: Attachment) {
  if (!attachment || typeof attachment.filename !== 'string' || safeFilename(attachment.filename) !== attachment.filename) throw new Error('Tên tệp kết quả không an toàn.');
  if (!(attachment.bytes instanceof Uint8Array) || attachment.bytes.byteLength < 1) throw new Error(`Tệp "${attachment.filename}" không có dữ liệu.`);
  if (typeof attachment.mimeType !== 'string' || !attachment.mimeType.includes('/') || /[\r\n]/.test(attachment.mimeType)) throw new Error('Kiểu tệp xuất không hợp lệ.');
}
function includesAscii(bytes: Uint8Array, value: string): boolean {
  const search = new TextEncoder().encode(value);
  const first = search[0];
  for (let start = 0; start <= bytes.length - search.length; start++) {
    if (bytes[start] !== first) continue;
    let i = 1;
    while (i < search.length && bytes[start + i] === search[i]) i++;
    if (i === search.length) return true;
  }
  return false;
}
function validateEmlOnlyFraming(file: Attachment): void {
  ensureAttachment(file);
  const prefix = new TextDecoder().decode(file.bytes.subarray(0, 16 * 1024));
  const headerEnd = prefix.indexOf('\r\n\r\n');
  const headers = headerEnd >= 0 ? prefix.slice(0, headerEnd).replace(/\r\n[ \t]/g, ' ') : '';
  const contentType = /^Content-Type: multipart\/mixed\s*;(?:[^\r\n]*?\s*)boundary="?([a-zA-Z0-9_-]{1,70})"?(?:[;\s]|$)/im.exec(headers);
  if (!/^To:[^\r\n]+\r?$/im.test(headers) || !/^MIME-Version: 1\.0\r?$/im.test(headers) ||
      !/^X-Unsent: 1\r?$/im.test(headers) || !contentType) {
    throw new Error('Tệp EML-only chưa có cấu trúc MIME nháp kèm tài liệu.');
  }
  const boundary = contentType[1];
  const finalLine = new TextEncoder().encode('\r\n--' + boundary + '--\r\n');
  const tail = file.bytes.subarray(Math.max(0, file.bytes.length - finalLine.length));
  const body = file.bytes.subarray(headerEnd + 4);
  if (tail.length !== finalLine.length || !tail.every((value, i) => value === finalLine[i]) ||
      !includesAscii(body, '\r\nContent-Disposition: attachment') ||
      (!includesAscii(body, '\r\nContent-Type: application/pdf') &&
       !includesAscii(body, '\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document'))) {
    throw new Error('Tệp EML-only bị thiếu nội dung đính kèm hoặc kết thúc MIME.');
  }
}
function validateGenerated(output: GenerateResult): void {
  if (!Array.isArray(output.documents)) throw new Error('Danh sách tài liệu đầu ra không hợp lệ.');
  if (output.emlOnly !== undefined && output.emlOnly !== true) throw new Error('Chế độ đầu ra EML không hợp lệ.');
  if (output.emlOnly === true) {
    if (output.documents.length || !output.eml) throw new Error('Chế độ chỉ EML phải có email và không được chứa tài liệu độc lập.');
    // buildEml verifies MIME readback and exact attachment hashes; do not duplicate its
    // full decode here. Validate bounded headers and framing to reject obvious corrupt
    // EML-only callbacks/results, without keeping another large decoded attachment in RAM.
    validateEmlOnlyFraming(output.eml);
  } else if (!output.documents.length) {
    throw new Error('Hồ sơ chưa tạo được tài liệu.');
  }
  const used = new Set<string>();
  for (const attachment of [...output.documents, ...(output.eml ? [output.eml] : [])]) {
    ensureAttachment(attachment);
    const key = keyOf(attachment.filename);
    if (used.has(key)) throw new Error(`Tên tệp đầu ra trùng trong hồ sơ: ${attachment.filename}`);
    used.add(key);
  }
  if (output.eml && (!/\.eml$/i.test(output.eml.filename) || output.eml.mimeType.toLowerCase() !== 'message/rfc822')) throw new Error('Tệp email phải là .eml (message/rfc822).');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** Generate sequentially to bound peak working memory. Caller may offload this to a Worker. */
export async function runBatch(options: BatchOptions): Promise<BatchReport> {
  const { rows, generate, filenameColumn, signal, onProgress, maxOutputBytes = MAX_OUTPUT_BYTES } = options;
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) throw new Error("Giới hạn bộ nhớ đầu ra không hợp lệ.");
  let retainedBytes = 0;
  const folders = options.allocatedFolders ?? allocateBatchFolders(rows, filenameColumn);
  const seenFolderKeys=new Set<string>(['report.csv','report.json']);
  for(const row of rows){const name=folders.get(row.id);if(!name||safeFilename(name)!==name||seenFolderKeys.has(keyOf(name)))throw new Error('Danh sách tên thư mục đã chọn không hợp lệ.');seenFolderKeys.add(keyOf(name));}
  const report: BatchReport = { results: [], total: rows.length, completed: 0, succeeded: 0, failed: 0, cancelled: 0, aborted: false };
  const progress = (rowId?: string) => onProgress?.({ total: report.total, completed: report.completed, succeeded: report.succeeded, failed: report.failed, cancelled: report.cancelled, rowId });
  progress();
  for (const row of rows) {
    const filename = folders.get(row.id)!;
    if (signal?.aborted) {
      report.aborted = true;
      report.cancelled++;
      report.results.push({ id: row.id, filename, documents: [], status: 'cancelled', error: 'Chưa xử lý do đã hủy.' });
      progress(row.id);
      continue;
    }
    try {
      const output = await generate(row, filename, signal);
      if (signal?.aborted) throw new DOMException('Đã hủy xử lý.', 'AbortError');
      validateGenerated(output);
      const generatedBytes = [...output.documents, ...(output.eml ? [output.eml] : [])].reduce((n, file) => n + file.bytes.byteLength, 0);
      if (retainedBytes + generatedBytes > maxOutputBytes) throw new Error('Đầu ra vượt giới hạn bộ nhớ; hãy chia lô nhỏ hơn.');
      retainedBytes += generatedBytes;
      report.results.push({ id: row.id, filename, documents: output.documents, eml: output.eml, ...(output.emlOnly ? { emlOnly: true as const } : {}), status: 'success' });
      report.succeeded++;
      report.completed++;
    } catch (error) {
      if (signal?.aborted) {
        report.aborted = true;
        report.cancelled++;
        report.results.push({ id: row.id, filename, documents: [], status: 'cancelled', error: 'Đã hủy xử lý; kết quả chưa được lưu.' });
      } else {
        report.failed++;
        report.completed++;
        report.results.push({ id: row.id, filename, documents: [], status: 'failed', error: errorText(error) });
      }
    }
    progress(row.id);
  }
  return report;
}

function csvSafe(value: string): string {
  // Prefix formula-triggering or leading control characters with apostrophe for spreadsheets.
  return /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(value) ? `'${value}` : value;
}
export function csvCell(value: string): string { return `"${csvSafe(value).replaceAll('"', '""')}"`; }

export function createManifest(report: BatchReport) {
  return {
    version: 1,
    total: report.total,
    completed: report.completed,
    succeeded: report.succeeded,
    failed: report.failed,
    cancelled: report.cancelled,
    aborted: report.aborted,
    entries: report.results.map(row => ({
      id: row.id,
      folder: row.filename,
      status: row.status,
      outputMode: row.status !== 'success' ? 'none' : row.emlOnly ? 'eml-only' : row.eml ? 'with-eml' : 'documents-only',
      files: row.status !== 'success' ? [] : [...row.documents, ...(row.eml ? [row.eml] : [])].map(file => ({
        path: `${row.filename}/${file.filename}`,
        mimeType: file.mimeType,
        bytes: file.bytes.byteLength,
      })),
      error: row.error ?? '',
    })),
  };
}

/** CSV readable by common Excel installs, plus exact unsanitized machine-readable JSON in the ZIP. */
export function buildManifestCsv(report: BatchReport): string {
  const rows = createManifest(report).entries.map(row => [row.id, row.folder, row.status, row.outputMode, row.files.map(f => f.path).join(' | '), row.error]);
  return '\uFEFF' + [['ID hồ sơ', 'Thư mục', 'Trạng thái', 'Chế độ xuất', 'Tệp', 'Lý do'], ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Package only verified successful records; failed and cancelled records stay explicit in reports. */
export function packageBatch(report: BatchReport, maxOutputBytes = MAX_OUTPUT_BYTES): Uint8Array {
  const counts = { success: 0, failed: 0, cancelled: 0 };
  for (const row of report.results) {
    if (!Object.hasOwn(counts, row.status)) throw new Error('Trạng thái hồ sơ không hợp lệ.');
    counts[row.status]++;
  }
  if (report.results.length !== report.total || counts.success !== report.succeeded || counts.failed !== report.failed || counts.cancelled !== report.cancelled || report.total !== report.succeeded + report.failed + report.cancelled || report.completed !== report.succeeded + report.failed) {
    throw new Error('Báo cáo lô không đầy đủ; chưa thể đóng gói.');
  }
  const entries: Record<string, Uint8Array> = Object.create(null);
  let size = 0;
  const folders = new Set<string>(['report.csv', 'report.json']);
  const seenIds = new Set<string>();
  for (const result of report.results) {
    if (!result.id || seenIds.has(result.id)) throw new Error('ID hồ sơ trùng trong báo cáo.');
    seenIds.add(result.id);
    if (result.status !== 'success') {
      if (result.documents.length || result.eml || result.emlOnly) throw new Error('Hồ sơ lỗi không được chứa dữ liệu đầu ra.');
      continue;
    }
    if (safeFilename(result.filename) !== result.filename || folders.has(keyOf(result.filename))) throw new Error('Thư mục hồ sơ không an toàn hoặc trùng.');
    folders.add(keyOf(result.filename));
    validateGenerated(result);
    for (const file of [...result.documents, ...(result.eml ? [result.eml] : [])]) {
      const path = `${result.filename}/${file.filename}`;
      if (own(entries, path)) throw new Error('Đường dẫn tệp trùng.');
      size += file.bytes.length;
      if (size > maxOutputBytes) throw new Error('Tổng tệp xuất quá lớn; hãy chia hồ sơ thành các lô nhỏ hơn.');
      entries[path] = file.bytes;
    }
  }
  entries['report.csv'] = strToU8(buildManifestCsv(report));
  entries['report.json'] = strToU8(JSON.stringify(createManifest(report), null, 2));
  // PDFs and EML attachments are often already compressed. Store without recompression.
  return zipSync(entries, { level: 0 });
}
