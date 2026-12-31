import {unzipSync, zipSync} from 'fflate';
import {DOMParser, type Document} from '@xmldom/xmldom';

export const MAX_DOCX_BYTES = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 1024;
const XML_DECLARATION = /^(?:\ufeff)?<\?xml\b[^?]*\?>/i;
const ROOT_REL = '_rels/.rels';

export class DocxError extends Error {
  constructor(message: string) {
    super(message); this.name = 'DocxError';
  }
}
export function docxFail(message: string): never { throw new DocxError(message); }
export type DocxArchive = Record<string, Uint8Array>;

type ZipRecord = {crc: number; size: number; compressed: number; compression: number};
const crcTable = new Uint32Array(256);
for (let n=0;n<256;n++) {
  let c=n;
  for(let k=0;k<8;k++) c=c&1 ? 0xedb88320^(c>>>1) : c>>>1;
  crcTable[n]=c>>>0;
}
function crc32(bytes: Uint8Array): number {
  let crc=0xffffffff;
  for(const value of bytes) crc=(crc>>>8)^crcTable[(crc^value)&255];
  return (crc^0xffffffff)>>>0;
}

function validPath(name: string) {
  const parts = name.replace(/\/$/,'').split('/');
  return !!name && /^[\x21-\x7e]+$/.test(name) && !/[\\:\x00-\x1f]/.test(name) &&
    !name.startsWith('/') && parts.every(p=>p && p!=='.' && p!=='..' && !['__proto__','prototype','constructor'].includes(p.toLowerCase()));
}

/** Read and bound ordinary ZIP central directory before inflating any entry. */
function readCentralDirectory(bytes: Uint8Array): Map<string, ZipRecord> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22 || bytes.byteLength > MAX_DOCX_BYTES) {
    docxFail('DOCX rỗng hoặc vượt giới hạn 32 MiB.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  for (; end >= Math.max(0,bytes.length-22-65535); end--) {
    if(view.getUint32(end,true) === 0x06054b50 && end + 22 + view.getUint16(end+20,true) === bytes.length) break;
  }
  if(end < Math.max(0,bytes.length-22-65535)) docxFail('DOCX không phải ZIP hoàn chỉnh.');
  const count = view.getUint16(end+10,true);
  const directorySize = view.getUint32(end+12,true);
  const directoryOffset = view.getUint32(end+16,true);
  if(view.getUint16(end+4,true) || view.getUint16(end+6,true) || view.getUint16(end+8,true)!==count ||
    !count || count>MAX_FILES || directoryOffset+directorySize!==end) docxFail('DOCX ZIP không được hỗ trợ hoặc thư mục bị hỏng.');
  const records = new Map<string, ZipRecord>();
  const names = new Set<string>();
  const intervals: {start:number;end:number}[]=[];
  let expanded=0;
  let pos=directoryOffset;
  for(let i=0;i<count;i++) {
    if(pos+46>end || view.getUint32(pos,true)!==0x02014b50) docxFail('Thư mục ZIP DOCX không hợp lệ.');
    const flags=view.getUint16(pos+8,true);
    const compression=view.getUint16(pos+10,true);
    const crc=view.getUint32(pos+16,true);
    const compressed=view.getUint32(pos+20,true);
    const size=view.getUint32(pos+24,true);
    const nameLen=view.getUint16(pos+28,true);
    const extraLen=view.getUint16(pos+30,true);
    const commentLen=view.getUint16(pos+32,true);
    const disk=view.getUint16(pos+34,true);
    const offset=view.getUint32(pos+42,true);
    const next=pos+46+nameLen+extraLen+commentLen;
    if(!nameLen || next>end || disk || (flags&1) || ![0,8].includes(compression) || offset+30>directoryOffset) docxFail('DOCX ZIP có mục bị mã hóa, lỗi hoặc không hỗ trợ.');
    const rawName=bytes.subarray(pos+46,pos+46+nameLen);
    const name=new TextDecoder('utf-8',{fatal:true}).decode(rawName);
    if(!validPath(name) || names.has(name.toLowerCase())) docxFail('DOCX ZIP có đường dẫn không an toàn hoặc trùng.');
    names.add(name.toLowerCase());
    if(view.getUint32(offset,true)!==0x04034b50 || view.getUint16(offset+6,true)!==flags || view.getUint16(offset+8,true)!==compression) docxFail('ZIP local header không khớp.');
    const localNameLen=view.getUint16(offset+26,true);
    const localExtraLen=view.getUint16(offset+28,true);
    const localStart=offset+30+localNameLen+localExtraLen;
    if(localNameLen!==nameLen || localStart+compressed>directoryOffset || rawName.some((b,j)=>bytes[offset+30+j]!==b)) docxFail('ZIP local path hoặc kích thước không khớp.');
    intervals.push({start:offset,end:localStart+compressed});
    expanded+=size;
    if(expanded>MAX_EXPANDED_BYTES || (/\.(?:xml|rels)$/i.test(name)&&size>MAX_XML_BYTES) ||
        (compression===0 && compressed!==size) || (compression===8&&size>0&&(!compressed || size>compressed*1032))) {
      docxFail('DOCX có dữ liệu giải nén vượt giới hạn an toàn.');
    }
    records.set(name,{crc,size,compressed,compression});
    pos=next;
  }
  if(pos!==end) docxFail('Thư mục ZIP có dữ liệu ngoài dự kiến.');
  intervals.sort((a,b)=>a.start-b.start);
  for(let i=1;i<intervals.length;i++) if(intervals[i].start<intervals[i-1].end) docxFail('ZIP chứa mục chồng dữ liệu.');
  return records;
}

export function decodeXml(bytes: Uint8Array): string {
  try {
    let decoder = 'utf-8';
    if(bytes[0]===0xff&&bytes[1]===0xfe || bytes[0]===0x3c&&bytes[1]===0) decoder='utf-16le';
    else if(bytes[0]===0xfe&&bytes[1]===0xff || bytes[0]===0&&bytes[1]===0x3c) decoder='utf-16be';
    const xml=new TextDecoder(decoder,{fatal:true}).decode(bytes);
    if(/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)) docxFail('DOCX chứa khai báo XML không an toàn.');
    // Only decoded Unicode encodings supported. Do not silently guess a legacy encoding.
    const declaration=XML_DECLARATION.exec(xml)?.[0];
    const encoding=declaration?.match(/\bencoding\s*=\s*(['"])([^'"]+)\1/i)?.[2]?.toLowerCase();
    if(encoding && !(decoder==='utf-8' ? ['utf-8','utf8'] : ['utf-16','utf16',decoder]).includes(encoding)) {
      docxFail('Mã hóa XML DOCX không được hỗ trợ.');
    }
    return xml;
  } catch (e) {
    if(e instanceof DocxError) throw e;
    docxFail('DOCX XML không đọc được dạng Unicode.');
  }
}

export function parseXml(bytes: Uint8Array): Document {
  const xml=decodeXml(bytes);
  try {
    const doc=new DOMParser({onError:()=>{throw new Error('XML invalid');}}).parseFromString(xml,'application/xml');
    if(!doc.documentElement) docxFail('DOCX XML không có phần tử gốc.');
    return doc;
  } catch (e) {
    if(e instanceof DocxError) throw e;
    docxFail('DOCX XML bị hỏng hoặc sai cú pháp.');
  }
}

export function encodeXml(xml: string): Uint8Array {
  return new TextEncoder().encode(xml.replace(XML_DECLARATION, declaration=>declaration.replace(/\bencoding\s*=\s*(['"])[^'"]+\1/i,'encoding="UTF-8"')));
}

const mainType='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
function validatePackage(files: DocxArchive): void {
  const types=files['[Content_Types].xml'];
  const rootRels=files[ROOT_REL];
  if(!types||!rootRels||!files['word/document.xml']) docxFail('DOCX không có các thành phần Word bắt buộc.');
  const typeRoot=parseXml(types).documentElement!;
  if(typeRoot.localName!=='Types'||typeRoot.namespaceURI!=='http://schemas.openxmlformats.org/package/2006/content-types') docxFail('DOCX Content Types không hợp lệ.');
  const overrides=[...Array.from(typeRoot.getElementsByTagNameNS(typeRoot.namespaceURI,'Override'))];
  const main=overrides.filter(node=>node.getAttribute('PartName')==='/word/document.xml');
  if(main.length!==1||main[0].getAttribute('ContentType')!==mainType) docxFail('File không phải tài liệu DOCX chuẩn.');
  if(Array.from(typeRoot.getElementsByTagName('*')).some(node=>/macroenabled|vbaProject|activex|oleobject/i.test(node.getAttribute('ContentType')??''))) docxFail('DOCX chứa thành phần thực thi không được hỗ trợ.');
  let officeDocumentCount=0;
  for(const [path,bytes] of Object.entries(files)) {
    if(/(?:^|\/)(?:vbaProject(?:Signature)?\.bin|activeX|embeddings|_xmlsignatures)(?:\/|$)/i.test(path)) docxFail('DOCX chứa chữ ký số, macro hoặc đối tượng nhúng không được hỗ trợ.');
    if(/\.(?:xml|rels)$/i.test(path)) decodeXml(bytes);
    if(!path.endsWith('.rels')) continue;
    const root=parseXml(bytes).documentElement!;
    if(root.localName!=='Relationships'||root.namespaceURI!=='http://schemas.openxmlformats.org/package/2006/relationships') docxFail('DOCX quan hệ gói không hợp lệ.');
    for(const rel of Array.from(root.getElementsByTagNameNS(root.namespaceURI,'Relationship'))) {
      const type=rel.getAttribute('Type')??'';
      const target=rel.getAttribute('Target')??'';
      const external=(rel.getAttribute('TargetMode')??'').toLowerCase()==='external';
      if(!type||!target) docxFail('DOCX quan hệ gói thiếu thuộc tính.');
      if(external&&!type.endsWith('/hyperlink')) docxFail('DOCX chứa liên kết dữ liệu bên ngoài không được hỗ trợ.');
      if(/(?:\/vbaProject|\/control|\/oleObject|\/attachedTemplate|\/aFChunk)$/i.test(type)) docxFail('DOCX chứa quan hệ thực thi hoặc nội dung nhúng.');
      if(path===ROOT_REL&&type.endsWith('/officeDocument')) {
        if(external||!(target==='word/document.xml'||target==='/word/document.xml')) docxFail('DOCX không ánh xạ đến tài liệu chính.');
        officeDocumentCount++;
      }
    }
  }
  if(officeDocumentCount!==1) docxFail('DOCX thiếu quan hệ tài liệu chính duy nhất.');
}

export function readDocxArchive(bytes: Uint8Array): DocxArchive {
  try {
    const records=readCentralDirectory(bytes);
    const files=unzipSync(bytes,{filter: info=>{
      const record=records.get(info.name);
      if(!record||record.size!==info.originalSize||record.compressed!==info.size||record.compression!==info.compression) docxFail('DOCX ZIP metadata không khớp.');
      return true;
    }});
    if(Object.keys(files).length!==records.size) docxFail('DOCX ZIP thiếu thành phần.');
    for(const [name,record] of records) {
      const file=files[name];
      if(!file||file.length!==record.size||crc32(file)!==record.crc) docxFail('DOCX ZIP có nội dung bị hỏng (CRC).');
    }
    validatePackage(files);
    return files;
  } catch(e) {
    if(e instanceof DocxError) throw e;
    docxFail('Không đọc được cấu trúc ZIP DOCX.');
  }
}
export function writeDocxArchive(files: DocxArchive): Uint8Array {
  try {
    let expanded=0;
    for(const [name,entry] of Object.entries(files)) {
      expanded+=entry.length;
      if(expanded>MAX_EXPANDED_BYTES||(/\.(?:xml|rels)$/i.test(name)&&entry.length>MAX_XML_BYTES)) docxFail('DOCX kết quả có dữ liệu giải nén vượt giới hạn.');
    }
    const output=zipSync(files,{level:6});
    if(output.length>MAX_DOCX_BYTES) docxFail('DOCX kết quả vượt giới hạn 32 MiB.');
    return output;
  } catch(e) {
    if(e instanceof DocxError) throw e;
    docxFail('Không đóng gói được DOCX kết quả.');
  }
}
