import { Inflate } from 'fflate';

/** XLSX is a ZIP container. Never hand an unbounded container to SheetJS. */
export const MAX_XLSX_CONTAINER_BYTES = 25 * 1024 * 1024;
export const MAX_XLSX_EXPANDED_BYTES = 64 * 1024 * 1024;
export const MAX_XLSX_ENTRY_BYTES = 48 * 1024 * 1024;
export const MAX_XLSX_ENTRIES = 2048;
const MAX_NAME_BYTES = 1024;
// Keep each inflater push small: even a maximal-ratio DEFLATE chunk expands to ~2 MiB.
const INFLATE_CHUNK_BYTES = 2048;

export class XlsxContainerError extends Error {
  constructor(message: string) {
    super(`XLSX: ${message}`);
    this.name = 'XlsxContainerError';
  }
}
const fail = (message: string): never => { throw new XlsxContainerError(message); };
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  crcTable[i] = value >>> 0;
}
function crcUpdate(crc: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 0xff];
  return crc >>> 0;
}

type ZipEntry = {
  name: string;
  crc: number;
  compressed: number;
  size: number;
  method: 0 | 8;
  localOffset: number;
  dataStart: number;
  end: number;
};

function checkedName(bytes: Uint8Array, utf8: boolean): { name: string; key: string } {
  if (!bytes.length || bytes.length > MAX_NAME_BYTES) fail('Tên mục ZIP rỗng hoặc quá dài.');
  let name = '';
  if (utf8) {
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { fail('Tên mục ZIP không đúng UTF-8.'); }
  } else {
    for (const byte of bytes) name += String.fromCharCode(byte);
  }
  const components = name.replace(/\/$/, '').split('/');
  if (name.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(name) || !components.length) fail('Đường dẫn mục ZIP không an toàn.');
  const decodedParts: string[] = [];
  for (const part of components) {
    let decoded: string;
    try { decoded = decodeURIComponent(part); }
    catch { return fail('Đường dẫn mục ZIP có mã hóa không hợp lệ.'); }
    if (!part || !decoded || decoded === '.' || decoded === '..' || /[/\\:\u0000-\u001f\u007f]/.test(decoded) ||
      ['__proto__', 'prototype', 'constructor'].includes(decoded.normalize('NFKC').toLowerCase())) fail('Đường dẫn mục ZIP không an toàn.');
    decodedParts.push(decoded);
  }
  return { name, key: decodedParts.join('/').normalize('NFKC').toLowerCase() };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Bounds and consistency checks for fields SheetJS uses from both ZIP headers. */
function checkExtras(view: DataView, start: number, end: number): void {
  const ids = new Set<number>();
  for (let pos = start; pos < end;) {
    if (pos + 4 > end) fail('Trường mở rộng ZIP bị cắt.');
    const id = view.getUint16(pos, true);
    const size = view.getUint16(pos + 2, true);
    const valueStart = pos + 4;
    const next = valueStart + size;
    if (next > end || ids.has(id)) fail('Trường mở rộng ZIP hỏng hoặc trùng.');
    ids.add(id);
    if (id === 0x0001 || id === 0x9901) fail('Không hỗ trợ ZIP64 hoặc ZIP mã hóa.');
    // Extended UNIX timestamp field is interpreted by SheetJS. Verify it cannot read past the field.
    if (id === 0x5455) {
      if (!size) fail('Mốc thời gian ZIP không hợp lệ.');
      const flags = view.getUint8(valueStart);
      let expected = 1 + ((flags & 1) ? 4 : 0);
      if (size > 5) expected += ((flags & 2) ? 4 : 0) + ((flags & 4) ? 4 : 0);
      if (expected > size) fail('Mốc thời gian ZIP bị cắt.');
    }
    pos = next;
  }
}

function inspectDirectory(input: Uint8Array): ZipEntry[] {
  if (input.length < 22 || input.length > MAX_XLSX_CONTAINER_BYTES) fail('Tệp rỗng, không hoàn chỉnh hoặc vượt quá 25 MiB.');
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  // SheetJS takes the *last* EOCD signature. Reject fake signatures inside an archive comment.
  let eocd = -1;
  for (let pos = input.length - 4; pos >= Math.max(0, input.length - 22 - 65535); pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) { eocd = pos; break; }
  }
  if (eocd < 0 || eocd + 22 > input.length || eocd + 22 + view.getUint16(eocd + 20, true) !== input.length) fail('Thư mục ZIP bị cắt hoặc không hợp lệ.');
  const count = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryStart = view.getUint32(eocd + 16, true);
  if (view.getUint16(eocd + 4, true) || view.getUint16(eocd + 6, true) || view.getUint16(eocd + 8, true) !== count) fail('Không hỗ trợ ZIP nhiều phần.');
  if (!count || count > MAX_XLSX_ENTRIES) fail(`Số mục ZIP vượt giới hạn ${MAX_XLSX_ENTRIES} hoặc không có dữ liệu.`);
  if (directoryStart <= 0 || directoryStart + directorySize !== eocd || directorySize < count * 46) fail('Vị trí/kích thước thư mục ZIP không hợp lệ.');
  let expanded = 0, pos = directoryStart;
  const items: ZipEntry[] = [];
  const paths = new Set<string>();
  const exactPaths = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > eocd || view.getUint32(pos, true) !== 0x02014b50) fail('Mục thư mục ZIP không hợp lệ.');
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compressed = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const disk = view.getUint16(pos + 34, true);
    const localOffset = view.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLength;
    const extrasEnd = nameEnd + extraLength;
    const next = extrasEnd + commentLength;
    if (next > eocd || disk) fail('Mục thư mục ZIP bị cắt hoặc không được hỗ trợ.');
    if ((flags & ~0x080e) !== 0 || (method !== 0 && method !== 8) || view.getUint16(pos + 6, true) > 20) fail('ZIP có mã hóa, cờ hoặc phương pháp nén không được hỗ trợ.');
    if (method === 0 && (flags & 6)) fail('Cờ nén không khớp phương pháp ZIP.');
    const rawName = input.subarray(nameStart, nameEnd);
    const { name, key } = checkedName(rawName, Boolean(flags & 0x0800));
    if (paths.has(key)) fail('Đường dẫn mục ZIP trùng nhau.');
    paths.add(key);
    exactPaths.add(name);
    // Embedded macros are outside this data-only importer; no macro-enabled workbook support.
    if (/^xl\/(?:vbaproject\.bin|macrosheets\/|activex\/)/i.test(name)) fail('Không hỗ trợ XLSX có macro hoặc điều khiển ActiveX.');
    checkExtras(view, nameEnd, extrasEnd);
    expanded += size;
    if (size > MAX_XLSX_ENTRY_BYTES || expanded > MAX_XLSX_EXPANDED_BYTES) fail('Dữ liệu sau giải nén vượt giới hạn an toàn 64 MiB (48 MiB mỗi mục).');
    if ((method === 0 && compressed !== size) || (method === 8 && (!compressed || size > compressed * 1032 + 258)) || (name.endsWith('/') && size !== 0)) {
      fail('Kích thước mục ZIP không khớp hoặc tỷ lệ nén không hợp lệ.');
    }
    if (localOffset + 30 > directoryStart || view.getUint32(localOffset, true) !== 0x04034b50) fail('Đầu mục ZIP cục bộ không hợp lệ.');
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc = view.getUint32(localOffset + 14, true);
    const localCompressed = view.getUint32(localOffset + 18, true);
    const localSize = view.getUint32(localOffset + 22, true);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const localNameStart = localOffset + 30;
    const localNameEnd = localNameStart + localNameLength;
    const dataStart = localNameEnd + localExtraLength;
    const dataEnd = dataStart + compressed;
    if (localFlags !== flags || localMethod !== method || localNameLength !== nameLength ||
      view.getUint16(localOffset + 4, true) !== view.getUint16(pos + 6, true) ||
      dataStart > directoryStart || dataEnd > directoryStart ||
      !equalBytes(input.subarray(localNameStart, localNameEnd), rawName)) fail('Mục ZIP cục bộ không khớp thư mục chính.');
    checkExtras(view, localNameEnd, dataStart);
    let end = dataEnd;
    if (flags & 8) {
      if ((localCrc !== 0 && localCrc !== crc) || (localCompressed !== 0 && localCompressed !== compressed) || (localSize !== 0 && localSize !== size)) {
        fail('Thông tin kích thước mục ZIP cục bộ không khớp.');
      }
      if (end + 4 > directoryStart) fail('Mục ZIP thiếu mô tả dữ liệu.');
      if (view.getUint32(end, true) === 0x08074b50) end += 4;
      if (end + 12 > directoryStart || view.getUint32(end, true) !== crc ||
        view.getUint32(end + 4, true) !== compressed || view.getUint32(end + 8, true) !== size) fail('Mô tả dữ liệu ZIP không khớp.');
      end += 12;
    } else if (localCrc !== crc || localCompressed !== compressed || localSize !== size) {
      fail('Mã kiểm tra hoặc kích thước ZIP cục bộ không khớp.');
    }
    items.push({ name, crc, compressed, size, method: method as 0 | 8, localOffset, dataStart, end });
    pos = next;
  }
  if (pos !== eocd) fail('Có dữ liệu ngoài thư mục ZIP đã khai báo.');
  if (!exactPaths.has('[Content_Types].xml') || !exactPaths.has('xl/workbook.xml')) fail('ZIP không chứa cấu trúc workbook XLSX được hỗ trợ.');
  // Avoid overlapping local entries, hidden unindexed records, prepended data and undeclared bytes.
  const ordered = [...items].sort((a, b) => a.localOffset - b.localOffset);
  let cursor = 0;
  for (const item of ordered) {
    if (item.localOffset !== cursor) fail('Các mục ZIP chồng lấn hoặc có dữ liệu không được khai báo.');
    cursor = item.end;
  }
  if (cursor !== directoryStart) fail('Có dữ liệu ngoài các mục ZIP đã khai báo.');
  return items;
}

/**
 * Validate actual length and CRC with a bounded streaming inflater.
 * This catches forged declarations, damaged compressed bytes and truncated parts without
 * building an uncompressed archive or allocating every expanded member simultaneously.
 */
function verifyActualData(input: Uint8Array, entries: ZipEntry[]) {
  for (const item of entries) {
    const payload = input.subarray(item.dataStart, item.dataStart + item.compressed);
    let produced = 0;
    let crc = 0xffffffff;
    const consume = (chunk: Uint8Array) => {
      produced += chunk.byteLength;
      if (produced > item.size) fail('Dữ liệu giải nén lớn hơn kích thước đã khai báo.');
      crc = crcUpdate(crc, chunk);
    };
    if (item.method === 0) consume(payload);
    else {
      try {
        const inflater = new Inflate(consume);
        for (let offset = 0; offset < payload.length; offset += INFLATE_CHUNK_BYTES) {
          const end = Math.min(payload.length, offset + INFLATE_CHUNK_BYTES);
          inflater.push(payload.subarray(offset, end), end === payload.length);
        }
      } catch (cause) {
        if (cause instanceof XlsxContainerError) throw cause;
        fail('Dữ liệu nén ZIP bị hỏng hoặc bị cắt.');
      }
    }
    if (produced !== item.size || ((crc ^ 0xffffffff) >>> 0) !== item.crc) fail('Mã kiểm tra CRC hoặc kích thước dữ liệu ZIP không khớp.');
  }
}

export function validateXlsxContainer(bytes: Uint8Array | ArrayBuffer): void {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const entries = inspectDirectory(input);
  verifyActualData(input, entries);
}
