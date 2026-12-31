import { createMimeMessage } from 'mimetext/browser';
import PostalMime from 'postal-mime';
import type { Attachment, EmailRequest } from '../contracts';

const encoder = new TextEncoder();
const CRLF = '\r\n';
/** An explicit local allocation guard, not an SMTP/provider send limit. */
export const MAX_EML_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_SUBJECT_BYTES = 2048;
const MAX_ATTACHMENT_COUNT = 64;
const windowsReserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const unsafeFilename = /[\\/:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const headerControl = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export class EmlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmlValidationError';
  }
}

function fail(message: string): never {
  throw new EmlValidationError(message);
}

/** Narrow, predictable addressing: one bare ASCII address, no names/lists/quoted locals. */
export function normalizeEmailAddress(value: unknown, label = 'Địa chỉ email'): string {
  if (typeof value !== 'string' || headerControl.test(value)) fail(`${label} không hợp lệ.`);
  const address = value.trim();
  if (address.length > 254 || !/^[\x21-\x7e]+$/.test(address)) fail(`${label} không hợp lệ.`);
  const addresses = address.split('@');
  if (addresses.length !== 2) fail(`${label} phải là một email duy nhất.`);
  const [local, domain] = addresses;
  const dotAtom = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/;
  const domainLabel = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;
  const labels = domain.split('.');
  if (local.length > 64 || !dotAtom.test(local) || labels.length < 2 ||
      domain.length > 253 || labels.some(label => !domainLabel.test(label))) {
    fail(`${label} không hợp lệ (cần một địa chỉ ASCII, ví dụ an@example.com).`);
  }
  return address;
}

export function validateEmlFilename(filename: unknown): asserts filename is string {
  if (typeof filename !== 'string' || !filename || unsafeFilename.test(filename.replace(/[\u200c\u200d]/g, '')) ||
      filename.trim() !== filename || filename.endsWith('.') || filename === '.' || filename === '..' ||
      windowsReserved.test(filename.normalize('NFKC').split('.')[0].trim()) || encoder.encode(filename).length > 240) {
    fail('Tên tệp không an toàn hoặc dài quá 240 byte UTF-8.');
  }
  if (filename.startsWith('.')) fail('Tên tệp không được bắt đầu bằng dấu chấm.');
  // TextEncoder otherwise silently replaces unpaired UTF-16 surrogates.
  if (new TextDecoder().decode(encoder.encode(filename)) !== filename) fail('Tên tệp chứa ký tự Unicode lỗi.');
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n|\r|\n/g, CRLF);
}

function assertText(value: unknown, name: string, byteLimit: number, isHeader = false): asserts value is string {
  if (typeof value !== 'string' ||
      (isHeader ? headerControl.test(value.replace(/[\u200c\u200d]/g, '')) : /[\u0000\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))) {
    fail(`${name} chứa ký tự không hợp lệ.`);
  }
  const bytes = encoder.encode(value);
  if (bytes.length > byteLimit || new TextDecoder().decode(bytes) !== value) {
    fail(`${name} quá dài hoặc chứa ký tự Unicode lỗi.`);
  }
}

function validateRequest(request: EmailRequest): EmailRequest {
  if (!request || typeof request !== 'object') fail('Không có dữ liệu email.');
  const recipient = normalizeEmailAddress(request.recipient, 'Người nhận');
  const sender = request.sender == null || request.sender === '' ? undefined : normalizeEmailAddress(request.sender, 'Người gửi');
  assertText(request.subject, 'Tiêu đề', MAX_SUBJECT_BYTES, true);
  if (!request.subject.trim()) fail('Tiêu đề email không được để trống.');
  assertText(request.body, 'Nội dung', MAX_BODY_BYTES);
  if (!Array.isArray(request.attachments) || request.attachments.length > MAX_ATTACHMENT_COUNT) {
    fail(`Tối đa ${MAX_ATTACHMENT_COUNT} tệp đính kèm trong một email.`);
  }
  const names = new Set<string>();
  let bytesTotal = 0;
  const attachments: Attachment[] = [];
  for (const attachment of request.attachments) {
    if (!attachment || typeof attachment !== 'object') fail('Tệp đính kèm không hợp lệ.');
    validateEmlFilename(attachment.filename);
    const key = attachment.filename.normalize('NFC').toLowerCase();
    if (names.has(key)) fail(`Tên tệp đính kèm bị trùng: ${attachment.filename}.`);
    names.add(key);
    const mimeType = attachment.mimeType;
    if (typeof mimeType !== 'string' || mimeType.length > 127 ||
        !/^[a-z0-9!#$&^_.+\-]+\/[a-z0-9!#$&^_.+\-]+$/i.test(mimeType) ||
        /^(multipart|message)\//i.test(mimeType)) fail('Loại MIME của tệp đính kèm không hợp lệ.');
    if (!(attachment.bytes instanceof Uint8Array) || !attachment.bytes.length) fail('Tệp đính kèm rỗng hoặc không phải dữ liệu nhị phân.');
    bytesTotal += attachment.bytes.length;
    if (bytesTotal > MAX_EML_ATTACHMENT_BYTES) fail('Tổng tệp đính kèm vượt 32 MiB cho một email.');
    attachments.push({filename: attachment.filename, mimeType: mimeType.toLowerCase(), bytes: attachment.bytes});
  }
  return {recipient, sender, subject: request.subject, body: normalizeLineEndings(request.body), attachments};
}

/** At most 76 characters per Base64 transfer-encoding line, without a giant binary string. */
function base64Lines(bytes: Uint8Array): string {
  const lines: string[] = [];
  // 57 bytes => 76 Base64 characters. Chunk length is divisible by 3.
  const chunkBytes = 57 * 128;
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    let binary = '';
    for (let i = offset; i < Math.min(offset + chunkBytes, bytes.length); i++) binary += String.fromCharCode(bytes[i]);
    const encoded = btoa(binary);
    // Keep only one string per chunk instead of an array per 76-byte line.
    lines.push((encoded.match(/.{1,76}/g) ?? []).join(CRLF));
  }
  return lines.join(CRLF);
}

/** RFC 2047 encoded-word ≤75 chars, split only on UTF-8 codepoint boundaries. */
function encodeSubject(value: string): string {
  const chunks: string[] = [];
  let text = '';
  let byteCount = 0;
  for (const char of value) {
    const len = encoder.encode(char).length;
    if (byteCount + len > 42) {
      chunks.push(`=?UTF-8?B?${base64Lines(encoder.encode(text))}?=`);
      byteCount = 0;
      text = '';
    }
    text += char;
    byteCount += len;
  }
  chunks.push(`=?UTF-8?B?${base64Lines(encoder.encode(text))}?=`);
  return chunks.join(CRLF + ' ');
}

/** RFC 2231 parameter continuation (UTF-8 bytes percent encoded). */
function filenameParameters(key: 'name' | 'filename', value: string): string {
  // Use a single ordinary parameter for short ASCII names. For Unicode/long
  // names use only the extended form: duplicate ASCII fallbacks are ambiguous
  // in MIME readers that retain either the first or last parameter.
  if (/^[A-Za-z0-9._ -]{1,55}$/.test(value)) return `;${CRLF} ${key}="${value}"`;
  const segments: string[] = [];
  let segment = '';
  for (const char of value) {
    const encoded = [...encoder.encode(char)].map(byte => '%' + byte.toString(16).padStart(2, '0').toUpperCase()).join('');
    if (segment.length + encoded.length > 42) {
      segments.push(segment);
      segment = '';
    }
    segment += encoded;
  }
  segments.push(segment);
  if (segments.length === 1) return `;${CRLF} ${key}*=UTF-8''${segments[0]}`;
  return segments.map((part, index) =>
    `;${CRLF} ${key}*${index}*=${index === 0 ? "UTF-8''" : ''}${part}`).join('');
}

function cryptoApi(): Crypto {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== 'function') {
    fail('Trình duyệt cần môi trường bảo mật (HTTPS/localhost) để xác minh tệp đính kèm.');
  }
  return globalThis.crypto;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  // Own a non-shared BufferSource, even when the input is a subarray.
  const copy = new Uint8Array(bytes);
  const digest = await cryptoApi().subtle.digest('SHA-256', copy);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function readAscii(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || !bytes.length) fail('File EML rỗng hoặc không hợp lệ.');
  // Bound tolerant parsers. Raw EML contains only ASCII, because every untrusted value is validated or transfer encoded.
  if (bytes.length > Math.ceil(MAX_EML_ATTACHMENT_BYTES * 1.45) + 2 * 1024 * 1024) fail('File EML vượt giới hạn xác minh.');
  let lineLength = 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (byte === 13 && bytes[index + 1] === 10) {
      index++;
      lineLength = 0;
    } else {
      if (byte !== 9 && (byte < 32 || byte > 126)) fail('EML không dùng định dạng ASCII/MIME với dòng CRLF hợp lệ.');
      if (++lineLength > 998) fail('EML có dòng vượt giới hạn RFC 5322.');
    }
  }
  if (bytes[bytes.length - 2] !== 13 || bytes[bytes.length - 1] !== 10) fail('EML thiếu kết thúc dòng.');
  const value = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  return value;
}

async function verifyNormalized(request: EmailRequest, bytes: Uint8Array): Promise<void> {
  const raw = readAscii(bytes);
  const parsed = await PostalMime.parse(bytes);
  const headers = parsed.headers.map(header => header.key);
  for (const key of ['date','to','subject','message-id','mime-version','content-type','x-unsent']) {
    if (headers.filter(name => name === key).length !== 1) fail(`Thiếu hoặc trùng header ${key}.`);
  }
  if (headers.filter(name => name === 'from').length !== (request.sender ? 1 : 0)) fail('Header người gửi bị sai.');
  const allowed = new Set(['date','to','subject','message-id','mime-version','content-type','x-unsent']);
  if (request.sender) allowed.add('from');
  if (!request.attachments.length) {
    allowed.add('content-transfer-encoding');
    if (headers.filter(name => name === 'content-transfer-encoding').length !== 1 ||
        parsed.headers.find(header => header.key === 'content-transfer-encoding')?.value !== 'base64') fail('EML sai kiểu mã hóa nội dung.');
  }
  if (headers.some(name => !allowed.has(name))) fail('EML chứa header ngoài yêu cầu.');
  const to = parsed.to;
  if (to?.length !== 1 || to[0].address !== request.recipient || to[0].name !== '') fail('EML không khớp người nhận.');
  if (request.sender ? parsed.from?.address !== request.sender || parsed.from?.name !== '' : parsed.from !== undefined) fail('EML không khớp người gửi.');
  if (parsed.headers.find(header => header.key === 'x-unsent')?.value !== '1') fail('EML không có cờ thư nháp.');
  if (!parsed.messageId || !/^<[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}@hepi-batch\.invalid>$/.test(parsed.messageId)) fail('EML thiếu mã nhận diện.');
  if (!parsed.date || !Number.isFinite(Date.parse(parsed.date))) fail('EML không có ngày hợp lệ.');
  if (parsed.headers.find(header => header.key === 'mime-version')?.value !== '1.0') fail('MIME-Version sai.');
  if (parsed.subject !== request.subject) fail('EML không khớp tiêu đề.');
  if (normalizeLineEndings(parsed.text ?? '') !== request.body || parsed.html !== undefined) fail('EML không khớp nội dung văn bản.');
  if (parsed.attachments.length !== request.attachments.length) fail('EML sai số lượng tệp đính kèm.');

  const expectedType = request.attachments.length ? 'multipart/mixed' : 'text/plain';
  const contentType = parsed.headers.find(header => header.key === 'content-type')?.value ?? '';
  if (contentType.split(';')[0].trim().toLowerCase() !== expectedType) fail('EML sai kiểu MIME.');
  // A tolerant parser may accept truncated archives. Ensure complete framing when mixed.
  if (request.attachments.length) {
    const boundary = /(?:^|;)\s*boundary=([A-Za-z0-9_-]+)(?:;|$)/i.exec(contentType)?.[1];
    if (!boundary || !raw.endsWith(CRLF + '--' + boundary + '--' + CRLF)) fail('EML thiếu đóng multipart.');
    const boundaries = raw.split(CRLF).filter(line => line === '--' + boundary).length;
    if (boundaries !== request.attachments.length + 1) fail('EML có part ngoài yêu cầu.');
  }
  for (let index = 0; index < parsed.attachments.length; index++) {
    const actual = parsed.attachments[index];
    const expected = request.attachments[index];
    if (actual.disposition !== 'attachment' || actual.related || actual.filename !== expected.filename || actual.mimeType !== expected.mimeType) {
      fail(`EML sai tên, thứ tự hoặc loại tệp đính kèm thứ ${index + 1}.`);
    }
    if (typeof actual.content === 'string') fail('EML không đọc được dữ liệu đính kèm.');
    const value = new Uint8Array(actual.content);
    if (value.length !== expected.bytes.length || await sha256(value) !== await sha256(expected.bytes)) fail(`EML sai nội dung tệp đính kèm thứ ${index + 1}.`);
  }
}

/** Validate the independent reader's output against every field of a request. */
export async function verifyEml(request: EmailRequest, bytes: Uint8Array): Promise<void> {
  const normalized = validateRequest(request);
  try {
    await verifyNormalized(normalized, bytes);
  } catch (error) {
    if (error instanceof EmlValidationError) throw error;
    throw new EmlValidationError('Không đọc được file EML để xác minh.');
  }
}

/**
 * Create a local .eml file only (never contact an SMTP server).
 * X-Unsent: 1 is advisory: Outlook/mail-client draft handling varies.
 * With no sender, this is an unsent draft with From omitted, not a complete
 * RFC 5322 message suitable for sending until the mail client supplies From.
 */
export async function buildEml(request: EmailRequest, outputName = 'message.eml'): Promise<Attachment> {
  validateEmlFilename(outputName);
  if (!/\.eml$/i.test(outputName)) fail('Tên file email cần có đuôi .eml.');
  const normalized = validateRequest(request);
  // Capture attachment bytes before awaiting verification; a caller cannot
  // mutate the validated request while another step is hashing it.
  normalized.attachments = normalized.attachments.map(item => ({
    ...item, bytes: new Uint8Array(item.bytes),
  }));
  const msg = createMimeMessage();
  if (normalized.sender) msg.setSender({addr: normalized.sender});
  else {
    const from = msg.headers.fields.find(header => header.name === 'From');
    if (!from) fail('Không thể tạo bản nháp thiếu người gửi.');
    from.disabled = true;
  }
  msg.setRecipient({addr: normalized.recipient});
  msg.setHeader('Message-ID', `<${cryptoApi().randomUUID()}@hepi-batch.invalid>`);
  msg.setSubject(normalized.subject);
  // MIMEText's default subject encoder writes one arbitrarily long encoded-word.
  const subject = msg.headers.fields.find(header => header.name === 'Subject');
  if (!subject) fail('Không thể mã hóa tiêu đề email.');
  subject.dump = () => encodeSubject(normalized.subject);
  msg.setHeader('X-Unsent', '1');
  msg.addMessage({contentType:'text/plain', encoding:'base64', data:base64Lines(encoder.encode(normalized.body))});
  for (const item of normalized.attachments) {
    const part = msg.addAttachment({
      filename: 'attachment', contentType: item.mimeType, data: base64Lines(item.bytes),
    });
    // Do not let MIMEText interpolate raw Unicode or user-controlled header syntax.
    part.setHeader('Content-Type', item.mimeType + filenameParameters('name', item.filename));
    part.setHeader('Content-Disposition', 'attachment' + filenameParameters('filename', item.filename));
  }
  const raw = msg.asRaw();
  const result = encoder.encode(raw.endsWith(CRLF) ? raw : raw + CRLF);
  await verifyNormalized(normalized, result);
  return {filename: outputName, mimeType: 'message/rfc822', bytes: result};
}
