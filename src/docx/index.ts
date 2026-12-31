import {XMLSerializer, type Document, type Element, type Node} from '@xmldom/xmldom';
import {DocxError, docxFail, readDocxArchive, writeDocxArchive, parseXml, encodeXml, MAX_DOCX_BYTES} from './archive';
export {DocxError, MAX_DOCX_BYTES} from './archive';

const WORD_NAMESPACES = [
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
];
const XML_NAMESPACE='http://www.w3.org/XML/1998/namespace';
const MAX_PARAGRAPHS=10000;
const MAX_DOCUMENT_TEXT=5 * 1024 * 1024;
const MAX_REPLACEMENT_LENGTH=10000;
const MAX_TOTAL_REPLACEMENT_BYTES=2 * 1024 * 1024;
export const MAX_DOCX_FIELDS=512;
const encoder=new TextEncoder();
export const DOCX_MIME='application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface DocxParagraph {
  /** Stable position within a fingerprinted original package (not just a matching string). */
  id: string;
  part: string;
  /** Zero-based paragraph index within the XML part, including tables. */
  index: number;
  /** Text preview, including literal \t and \n for Word tabs/line breaks; not Word page layout. */
  text: string;
  table: boolean;
  selectable: boolean;
  /** Half-open UTF-16 offset ranges supported for safe replacement. */
  selectableRanges: {start:number;end:number}[];
  blockedReason?: string;
}

export interface DocxField {
  id: string;
  label: string;
  paragraphId: string;
  start: number;
  end: number;
  expectedText: string;
  fingerprint: string;
  kind: 'placeholder'|'manual';
}

export interface DocxTemplate {
  fingerprint: string;
  paragraphs: DocxParagraph[];
  fields: DocxField[];
  warnings: string[];
}

type TextSegment={start:number;end:number;node:Element;editable:boolean};
type InternalParagraph={preview:DocxParagraph;segments:TextSegment[]};
type Part={doc:Document;paragraphs:InternalParagraph[]};

function namespaceOf(doc:Document): string {
  const ns=doc.documentElement?.namespaceURI??'';
  if(!WORD_NAMESPACES.includes(ns)) docxFail('Cấu trúc XML Word không đúng namespace.');
  return ns;
}
function wElement(node: Node|null, ns:string, name: string): node is Element {
  return !!node && node.nodeType===1 && node.localName===name && node.namespaceURI===ns;
}
function hasAncestor(node:Node, ns:string, names:Set<string>):boolean {
  for(let parent=node.parentNode;parent;parent=parent.parentNode) {
    if(parent.nodeType===1 && parent.namespaceURI===ns&&names.has(parent.localName??'')) return true;
  }
  return false;
}

function runHidden(run:Element,ns:string):boolean {
  return Array.from(run.getElementsByTagNameNS(ns,'rPr')).some(pr=>
    ['vanish','webHidden','specVanish'].some(name=>Array.from(pr.getElementsByTagNameNS(ns,name)).some(item=>{
      const value=item.getAttributeNS(ns,'val');
      return value===null||!['0','false','off'].includes(value.toLowerCase());
    })));
}

function collectPart(doc:Document, part:string): InternalParagraph[] {
  const ns=namespaceOf(doc);
  const name=doc.documentElement?.localName;
  if(part==='word/document.xml'&&name!=='document' || /^word\/header\d+\.xml$/i.test(part)&&name!=='hdr' ||
      /^word\/footer\d+\.xml$/i.test(part)&&name!=='ftr' || part==='word/footnotes.xml'&&name!=='footnotes' ||
      part==='word/endnotes.xml'&&name!=='endnotes') docxFail('DOCX phần tài liệu có kiểu XML không đúng.');
  const paragraphs=Array.from(doc.getElementsByTagNameNS(ns,'p'));
  if(paragraphs.length>MAX_PARAGRAPHS) docxFail('DOCX có quá nhiều đoạn văn.');
  return paragraphs.map((paragraph,index)=>{
    const segments:TextSegment[]=[];
    const ranges:{start:number;end:number}[]=[];
    const textPieces:string[]=[];
    let offset=0;
    let barrier=true;
    let blockedReason:string|undefined;

    // Complex field and tracked-deletion contents are not safe text containers.
    // A dynamic field can extend across runs, so block its full paragraph.
    if(paragraph.getElementsByTagNameNS(ns,'fldChar').length||paragraph.getElementsByTagNameNS(ns,'instrText').length) {
      blockedReason='Đoạn chứa trường động của Word, chỉ xem.';
    } else if(hasAncestor(paragraph,ns,new Set(['txbxContent','del','moveFrom','sdt','ins','moveTo']))) {
      blockedReason='Đoạn nằm trong nội dung nhúng hoặc thay đổi theo dõi, chỉ xem.';
    }
    const append=(text:string,node:Element|null,editable=false)=>{
      if(!text) return;
      const start=offset;
      offset+=text.length;
      textPieces.push(text);
      if(node) segments.push({node,start,end:offset,editable});
      if(editable) {
        const previous=ranges[ranges.length-1];
        if(!barrier&&previous?.end===start) previous.end=offset;
        else ranges.push({start,end:offset});
        barrier=false;
      } else barrier=true;
    };
    const walk=(node:Node)=>{
      if(node.nodeType!==1) return;
      const element=node as Element;
      if(node!==paragraph&&wElement(node,ns,'p')) {barrier=true;return;}
      const local=node.namespaceURI===ns?node.localName:'';
      if(local==='pPr'||local==='rPr') return;
      if(local==='del'||local==='moveFrom') {barrier=true;return;}
      if(local==='drawing'||local==='pict'||local==='object'||local==='altChunk') {append('\ufffc',null);return;}
      if(local==='instrText'||local==='delText'||local==='fldChar') {barrier=true;return;}
      if(local==='tab'||local==='ptab'){append('\t',null);return;}
      if(local==='br'||local==='cr'){append('\n',null);return;}
      if(local==='noBreakHyphen'){append('\u2011',null);return;}
      if(local==='softHyphen'){append('\u00ad',null);return;}
      if(local==='sym'){append('\ufffc',null);return;}
      if(local==='t') {
        const run=element.parentNode;
        if(wElement(run,ns,'r')&&runHidden(run,ns)){barrier=true;return;}
        const text=element.textContent??'';
        const editable=!blockedReason&&wElement(run,ns,'r')&&run.parentNode===paragraph;
        append(text,element,editable);
        return;
      }
      // Do not allow a selection to cross bookmarks, comments or permission boundaries.
      if(['bookmarkStart','bookmarkEnd','commentRangeStart','commentRangeEnd','permStart','permEnd'].includes(local??'')) {
        barrier=true;return;
      }
      // Ordinary runs can be joined across style changes; other wrappers are read-only boundaries.
      const wrapper=element!==paragraph&&local!=='r'&&local!=='proofErr';
      if(wrapper) barrier=true;
      for(const child of Array.from(element.childNodes)) walk(child);
      if(wrapper) barrier=true;
    };
    walk(paragraph);
    if(!ranges.length&&!blockedReason&&offset>0) blockedReason='Đoạn không có vùng văn bản thường phù hợp để thay.';
    return {preview:{id:`${part}#p${index}`,part,index,text:textPieces.join(''),table:hasAncestor(paragraph,ns,new Set(['tc'])),
      selectable:ranges.length>0,selectableRanges:ranges,blockedReason},segments};
  });
}

function partNames(files:Record<string,Uint8Array>):string[] {
  const related=Object.keys(files).filter(name=>/^word\/(?:header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name));
  return ['word/document.xml',...related.sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))];
}

function readParts(files:Record<string,Uint8Array>):Map<string,Part> {
  const parts=new Map<string,Part>();
  let total=0, count=0;
  for(const part of partNames(files)) {
    const doc=parseXml(files[part]);
    const ns=namespaceOf(doc);
    const instructions=[
      Array.from(doc.getElementsByTagNameNS(ns,'instrText')).map(node=>node.textContent??'').join(''),
      ...Array.from(doc.getElementsByTagNameNS(ns,'fldSimple')).map(node=>node.getAttributeNS(ns,'instr')??'')
    ].join(' ');
    if(/\b(?:DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE|DATABASE)\b/i.test(instructions)) docxFail('DOCX có trường Word liên kết tới dữ liệu bên ngoài.');
    const paragraphs=collectPart(doc,part);
    total+=paragraphs.reduce((sum,p)=>sum+p.preview.text.length,0);
    count+=paragraphs.length;
    if(total>MAX_DOCUMENT_TEXT||count>MAX_PARAGRAPHS) docxFail('DOCX có quá nhiều văn bản hoặc đoạn để xử lý an toàn.');
    parts.set(part,{doc,paragraphs});
  }
  return parts;
}

async function fingerprint(bytes:Uint8Array):Promise<string> {
  if(!globalThis.crypto?.subtle) docxFail('Cần môi trường bảo mật HTTPS/localhost để xác minh mẫu DOCX.');
  const digest=await globalThis.crypto.subtle.digest('SHA-256',new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}

function validOffset(text:string,index:number):boolean {
  if(!Number.isInteger(index)||index<0||index>text.length) return false;
  // Do not allow a user selection to split a UTF-16 surrogate pair.
  if(index>0&&index<text.length&&/[\uD800-\uDBFF]/.test(text[index-1])&&/[\uDC00-\uDFFF]/.test(text[index])) return false;
  if(index>0&&index<text.length&&/\p{M}/u.test(text[index])) return false;
  return true;
}
function rangeIsEditable(paragraph:DocxParagraph,start:number,end:number):boolean {
  return validOffset(paragraph.text,start)&&validOffset(paragraph.text,end)&&start<end&&
    paragraph.selectableRanges.some(range=>start>=range.start&&end<=range.end);
}
function fieldId(paragraphId:string,start:number,end:number):string {
  return `docx:${paragraphId}:${start}-${end}`;
}
function makeField(templateFingerprint:string,paragraph:DocxParagraph,start:number,end:number,label:string,kind:DocxField['kind']):DocxField {
  if(!rangeIsEditable(paragraph,start,end)) docxFail('Vùng DOCX không phù hợp (chỉ chọn văn bản thường, không qua tab, ảnh, trường động hoặc đoạn khác).');
  if(typeof label!=='string'||!label.trim()||label.length>100||/[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) docxFail('Tên vùng DOCX không hợp lệ.');
  return {id:fieldId(paragraph.id,start,end),label:label.trim(),paragraphId:paragraph.id,start,end,
    expectedText:paragraph.text.slice(start,end),fingerprint:templateFingerprint,kind};
}
function detectFields(paragraphs:DocxParagraph[],id:string):DocxField[] {
  const fields:DocxField[]=[];
  for(const paragraph of paragraphs) {
    const marker=/(?<!\{)(?:\{\{([\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,79})\}\}|\{([\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,79})\})(?!\})/gu;
    for(const match of paragraph.text.matchAll(marker)) {
      const start=match.index!,end=start+match[0].length;
      if(rangeIsEditable(paragraph,start,end)) fields.push(makeField(id,paragraph,start,end,(match[1]??match[2]).trim(),'placeholder'));
      if(fields.length>MAX_DOCX_FIELDS) docxFail(`DOCX có nhiều hơn ${MAX_DOCX_FIELDS} trường mẫu.`);
    }
  }
  return fields;
}

/** Parse a local DOCX package and expose selectable paragraphs / explicit placeholders. */
export async function readDocxTemplate(bytes:Uint8Array):Promise<DocxTemplate> {
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.byteLength>MAX_DOCX_BYTES) docxFail('DOCX rỗng hoặc vượt 32 MiB.');
  const stable=new Uint8Array(bytes);
  const files=readDocxArchive(stable);
  const parts=readParts(files);
  const id=await fingerprint(stable);
  const paragraphs=[...parts.values()].flatMap(part=>part.paragraphs.map(p=>p.preview));
  const fields=detectFields(paragraphs,id);
  const blocked=paragraphs.filter(p=>!p.selectable&&p.text.length>0).length;
  const warnings:string[]=[];
  if(blocked) warnings.push(`${blocked} đoạn có nội dung phức tạp chỉ xem, không thay tự động.`);
  if(!paragraphs.some(p=>p.selectable)) warnings.push('Không có vùng văn bản thường có thể đánh dấu.');
  return {fingerprint:id,paragraphs,fields,warnings};
}

/** Create a user-selected field using the exact paragraph/offsets and original text. */
export function markDocxRange(template:DocxTemplate,paragraphId:string,start:number,end:number,label?:string):DocxField {
  const paragraph=template.paragraphs.find(p=>p.id===paragraphId);
  if(!paragraph) docxFail('Không tìm thấy đoạn văn DOCX.');
  return makeField(template.fingerprint,paragraph,start,end,label??`Vùng ${paragraph.index+1}.${start+1}`,'manual');
}

function normalizeValue(value:unknown):string {
  if(typeof value!=='string') docxFail('Thiếu giá trị trường DOCX.');
  if(value.length>MAX_REPLACEMENT_LENGTH || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value) ||
    new TextDecoder().decode(encoder.encode(value))!==value) docxFail('Dữ liệu thay thế DOCX quá dài hoặc chứa ký tự XML không hợp lệ.');
  return value.replace(/\r\n|\r/g,'\n');
}

/** Enforce the exact same value limits at preflight and at generation. */
export function validateDocxValues(fields:readonly DocxField[],values:Readonly<Record<string,string>>):Map<string,string>{
  if(!values||typeof values!=='object') docxFail('Thiếu dữ liệu thay thế DOCX.');
  const safeValues=new Map<string,string>();
  let total=0;
  for(const field of fields) {
    if(!Object.hasOwn(values,field.id)) docxFail(`Chưa có dữ liệu cho trường ${field.label}.`);
    const value=normalizeValue(values[field.id]);
    total+=encoder.encode(value).length;
    if(total>MAX_TOTAL_REPLACEMENT_BYTES) docxFail('Tổng nội dung thay thế DOCX vượt giới hạn.');
    safeValues.set(field.id,value);
  }
  return safeValues;
}

function setText(node:Element,value:string):void {
  node.setAttributeNS(XML_NAMESPACE,'xml:space','preserve');
  node.textContent=value;
}

/** Keep the style of the first selected run. Word tabs/newlines become native XML elements. */
function setTextWithBreaks(node:Element,value:string):void {
  const run=node.parentNode;
  const doc=node.ownerDocument;
  if(!run||!doc) docxFail('Không xác định được đoạn văn cần thay.');
  const tokens=value.split(/(\n|\t)/g);
  setText(node,tokens[0]??'');
  let previous:Node=node;
  const ns=node.namespaceURI!;
  const qualify=(local:string)=>node.prefix?`${node.prefix}:${local}`:local;
  for(const token of tokens.slice(1)) {
    if(!token) continue;
    const inserted=token==='\n'||token==='\t'
      ?doc.createElementNS(ns,qualify(token==='\n'?'br':'tab'))
      :doc.createElementNS(ns,qualify('t'));
    if(token!=='\n'&&token!=='\t') setText(inserted,token);
    run.insertBefore(inserted,previous.nextSibling);
    previous=inserted;
  }
}

function replaceRange(paragraph:InternalParagraph,field:DocxField,value:string):void {
  const segments=paragraph.segments.filter(s=>s.editable&&s.start<field.end&&s.end>field.start);
  if(!segments.length||segments[0].start>field.start||segments[segments.length-1].end<field.end) docxFail('Vùng đánh dấu không còn khớp.');
  const first=segments[0],last=segments[segments.length-1];
  const before=(first.node.textContent??'').slice(0,field.start-first.start);
  const after=(last.node.textContent??'').slice(field.end-last.start);
  if(first===last) setTextWithBreaks(first.node,before+value+after);
  else {
    setTextWithBreaks(first.node,before+value);
    segments.slice(1,-1).forEach(segment=>setText(segment.node,''));
    setText(last.node,after);
  }
}

type FieldGroup={part:string;byParagraph:Map<string,DocxField[]>};
function validateFields(parts:Map<string,Part>,fields:readonly DocxField[],id:string):Map<string,FieldGroup> {
  if(!Array.isArray(fields)||!fields.length||fields.length>MAX_DOCX_FIELDS) docxFail('Cần chọn từ 1 đến 512 vùng DOCX.');
  const groups=new Map<string,FieldGroup>();
  const paragraphs=new Map<string,DocxParagraph>();
  for(const part of parts.values()) for(const paragraph of part.paragraphs) paragraphs.set(paragraph.preview.id,paragraph.preview);
  const ids=new Set<string>();
  for(const field of fields) {
    if(!field||field.fingerprint!==id) docxFail('Mẫu DOCX đã thay đổi. Hãy đánh dấu vùng lại.');
    const paragraph=paragraphs.get(field.paragraphId);
    if(!paragraph||field.id!==fieldId(field.paragraphId,field.start,field.end)||!rangeIsEditable(paragraph,field.start,field.end)||
      paragraph.text.slice(field.start,field.end)!==field.expectedText) docxFail('Vùng DOCX đã thay đổi hoặc không hợp lệ.');
    if(ids.has(field.id)) docxFail('Vùng DOCX bị trùng.');
    ids.add(field.id);
    const group=groups.get(paragraph.part)??{part:paragraph.part,byParagraph:new Map<string,DocxField[]>()};
    const list=group.byParagraph.get(field.paragraphId)??[];
    list.push({...field});
    group.byParagraph.set(field.paragraphId,list);
    groups.set(paragraph.part,group);
  }
  for(const group of groups.values()) for(const list of group.byParagraph.values()) {
    list.sort((a,b)=>b.start-a.start);
    for(let i=1;i<list.length;i++) if(list[i].end>list[i-1].start) docxFail('Các vùng DOCX chồng lên nhau.');
  }
  return groups;
}

/**
 * Prepare one immutable original once per batch, then generate rows without re-reading its ZIP.
 * No network and no global text replacements.
 */
export async function createDocxGenerator(bytes:Uint8Array,template:DocxTemplate,fields:readonly DocxField[]) {
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.byteLength>MAX_DOCX_BYTES||!template) docxFail('Thiếu mẫu DOCX hoặc vượt 32 MiB.');
  const stable=new Uint8Array(bytes);
  const original=readDocxArchive(stable);
  const id=await fingerprint(stable);
  if(template.fingerprint!==id) docxFail('Mẫu DOCX đã thay đổi. Hãy tải mẫu và đánh dấu lại.');
  const originalParts=readParts(original);
  const groups=validateFields(originalParts,fields,id);
  const requiredFields=[...groups.values()].flatMap(group=>[...group.byParagraph.values()].flat());
  return (values:Readonly<Record<string,string>>):Uint8Array=>{
    const safeValues=validateDocxValues(requiredFields,values);
    const output:Record<string,Uint8Array>=Object.assign(Object.create(null),original);
    for(const group of groups.values()) {
      const doc=parseXml(original[group.part]);
      const paragraphs=collectPart(doc,group.part);
      const expected=paragraphs.map(p=>p.preview.text);
      for(const paragraph of paragraphs) {
        const list=group.byParagraph.get(paragraph.preview.id);
        if(!list) continue;
        for(const field of list) {
          const value=safeValues.get(field.id)!;
          expected[paragraph.preview.index]=expected[paragraph.preview.index].slice(0,field.start)+value+expected[paragraph.preview.index].slice(field.end);
          replaceRange(paragraph,field,value);
        }
      }
      const xml=new XMLSerializer().serializeToString(doc);
      const changed=encodeXml(xml);
      const verified=collectPart(parseXml(changed),group.part);
      if(verified.length!==expected.length||verified.some((p,i)=>p.preview.text!==expected[i])) docxFail('DOCX kết quả không khớp vùng đã đánh dấu. Không xuất file lỗi.');
      output[group.part]=changed;
    }
    return writeDocxArchive(output);
  };
}

/** Convenience for one row. Prefer createDocxGenerator for multi-row workflows. */
export async function generateDocx(bytes:Uint8Array,template:DocxTemplate,fields:readonly DocxField[],values:Readonly<Record<string,string>>):Promise<Uint8Array> {
  return (await createDocxGenerator(bytes,template,fields))(values);
}
