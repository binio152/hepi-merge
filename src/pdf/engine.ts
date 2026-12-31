import type { Font, Plugins, Schema, Template } from '@pdfme/common';
import { checkTemplate, isBlankPdf, normalizeSafeLinkUri, pt2mm } from '@pdfme/common';
import { generate } from '@pdfme/generator';
import { barcodes, image, text } from '@pdfme/schemas';
import { measureTextHeight } from '@pdfme/schemas/utils';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, degrees } from '@pdfme/pdf-lib';
import notoRanges from './assets/noto-sans-ranges.json';
import notoAdvances from './assets/noto-sans-advances.json';

export type PdfTemplate = Template;
export type PdfField = { id: string; label: string; page: number; type: string; number: number; required: boolean };
export type PdfIssue = { severity: 'error' | 'warning'; code: string; message: string; fieldId?: string; page?: number };
export type PdfOptions = { fontBytes?: Uint8Array; signal?: AbortSignal };
export const MAX_PDF_TEMPLATE_BYTES = 40 * 1024 * 1024;
export const MAX_PDF_TEMPLATE_PAGES = 30;
export const MAX_PDF_FIELDS = 200;
const MAX_IMAGE_ENCODED = 10 * 1024 * 1024;
const fontURL = new URL('./assets/NotoSans-Regular.ttf', import.meta.url);
export const PDF_FONT_NAME = 'Noto Sans';
let fontPromise: Promise<Font> | undefined;

export async function getPdfFont(bytes?: Uint8Array): Promise<Font> {
  if (bytes) {
    return { [PDF_FONT_NAME]: { data: Uint8Array.from(bytes), fallback: true, subset: true } };
  }
  if (!fontPromise) {
    fontPromise = fetch(fontURL).then(async (response) => {
      if (!response.ok) throw new Error('Không thể tải font tiếng Việt từ ứng dụng.');
      return { [PDF_FONT_NAME]: { data: new Uint8Array(await response.arrayBuffer()), fallback: true, subset: true } };
    }).catch(error => { fontPromise = undefined; throw error; });
  }
  return fontPromise;
}

export const pdfPlugins: Plugins = {
  Text: {
    ...text,
    propPanel: {
      ...text.propPanel,
      defaultSchema: {
        ...text.propPanel.defaultSchema,
        fontName: PDF_FONT_NAME,
        fontSize: 12,
        alignment: 'left',
        verticalAlignment: 'middle',
        textFormat: 'plain',
        fontColor: '#202328',
        content: 'Nội dung',
        lineHeight: 1.2,
        width: 60,
        height: 10,
      },
    },
  },
  Image: image,
  'QR code': barcodes.qrcode,
};

function issue(code: string, message: string, fieldId?: string, page?: number, severity: PdfIssue['severity'] = 'error'): PdfIssue {
  return { severity, code, message, ...(fieldId === undefined ? {} : {fieldId}), ...(page === undefined ? {} : {page}) };
}

class PdfTemplateError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'PdfTemplateError'; }
}

const fail = (code: string, message: string): never => { throw new PdfTemplateError(code, message); };
const finite = (x: number) => Number.isFinite(x);
const EPS = 0.01;
function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Đã hủy thao tác.', 'AbortError');
}
function hasPDFHeader(bytes: Uint8Array): boolean {
  return bytes.length > 8 && bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70 && bytes[4] === 45;
}
function toPdfBytes(data: unknown): Uint8Array<ArrayBuffer> {
  let result: Uint8Array<ArrayBuffer>;
  if (data instanceof Uint8Array) result = Uint8Array.from(data);
  else if (data instanceof ArrayBuffer) result = new Uint8Array(data.slice(0));
  else if (typeof data === 'string') {
    // Accept only a PDF data URI. Never let pdfme fetch a template from a URL.
    const prefix = 'data:application/pdf;base64,';
    if (!data.startsWith(prefix)) return fail('remote-base', 'Chỉ hỗ trợ mẫu PDF tải từ thiết bị.');
    const payload = data.slice(prefix.length);
    if (payload.length > MAX_PDF_TEMPLATE_BYTES * 4 / 3 + 8) return fail('size-limit', 'Mẫu PDF lớn hơn 40 MB.');
    try { result = Uint8Array.from(atob(payload), c => c.charCodeAt(0)); }
    catch { return fail('invalid-pdf', 'Dữ liệu mẫu PDF không hợp lệ.'); }
  } else return fail('invalid-pdf', 'Dữ liệu mẫu PDF không hợp lệ.');
  if (result.byteLength > MAX_PDF_TEMPLATE_BYTES) fail('size-limit', 'Mẫu PDF lớn hơn 40 MB.');
  if (!hasPDFHeader(result)) fail('invalid-pdf', 'Không nhận diện được định dạng PDF.');
  return result;
}

type PdfPageGeometry = { width: number; height: number; rotation: number; originX: number; originY: number; blank: boolean; hasLinks:boolean };
const safeCatalogDeny = ['OCProperties', 'AA', 'Perms', 'Collection', 'AF'];
function isHarmlessOpenAction(doc:PDFDocument):boolean {
  const action=doc.catalog.lookup(PDFName.of('OpenAction'));
  if(action instanceof PDFArray)return true; // initial view destination
  return action instanceof PDFDict && action.lookupMaybe(PDFName.of('S'),PDFName)===PDFName.of('GoTo')
    && action.has(PDFName.of('D'))&&!action.has(PDFName.of('Next'));
}
function isSafeLink(annotation:PDFDict):boolean {
  if(annotation.lookupMaybe(PDFName.of('Subtype'),PDFName)!==PDFName.of('Link'))return false;
  if(annotation.has(PDFName.of('AA'))||annotation.has(PDFName.of('AP')))return false;
  const action=annotation.lookupMaybe(PDFName.of('A'),PDFDict);
  if(!action||action.lookupMaybe(PDFName.of('S'),PDFName)!==PDFName.of('URI')||action.has(PDFName.of('Next')))return false;
  const uri=action.lookupMaybe(PDFName.of('URI'),PDFString,PDFHexString);
  return !!(uri&&normalizeSafeLinkUri(uri.decodeText()));
}
async function inspectPdf(bytes: Uint8Array): Promise<{ doc: PDFDocument; pages: PdfPageGeometry[] }> {
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true }); }
  catch { return fail('invalid-pdf', 'Không mở được PDF: tệp bị hỏng hoặc cần mật khẩu.'); }
  if (doc.isEncrypted) fail('encrypted', 'Cần bỏ mật khẩu PDF trước khi dùng làm mẫu.');
  const count = doc.getPageCount();
  if (count < 1 || count > MAX_PDF_TEMPLATE_PAGES) fail('page-limit', 'Mẫu PDF phải có từ 1 đến 30 trang.');
  const interactive = () => fail('interactive-pdf','PDF có biểu mẫu, tệp đính kèm, lớp ẩn hoặc hành động đặc biệt. Hãy dùng bản PDF đã làm phẳng.');
  if(safeCatalogDeny.some(flag=>doc.catalog.has(PDFName.of(flag))))interactive();
  if(doc.catalog.has(PDFName.of('AcroForm'))){
    const form=doc.catalog.lookupMaybe(PDFName.of('AcroForm'),PDFDict);
    if(!form||form.has(PDFName.of('XFA'))||form.has(PDFName.of('SigFlags'))||doc.getForm().getFields().length>0)interactive();
  }
  if(doc.catalog.has(PDFName.of('OpenAction'))&&!isHarmlessOpenAction(doc))interactive();
  if(doc.catalog.has(PDFName.of('Names'))){
    const names=doc.catalog.lookupMaybe(PDFName.of('Names'),PDFDict);
    // Named page destinations are harmless; other name trees may contain JavaScript or files.
    if(!names||names.keys().some(key=>key!==PDFName.of('Dests')))interactive();
  }
  let area = 0;
  const pages: PdfPageGeometry[] = [];
  for (const [index, page] of doc.getPages().entries()) {
    const media = page.getMediaBox(), crop = page.getCropBox();
    const pageNum = index + 1;
    if (![media.x, media.y, media.width, media.height].every(finite) || media.width <= 0 || media.height <= 0) {
      fail('invalid-page-size', 'Kích thước trang PDF không hợp lệ (trang ' + pageNum + ').');
    }
    if (media.width > 2400 || media.height > 2400) fail('page-size-limit', 'Trang quá lớn để thiết kế mẫu trên trình duyệt.');
    area += media.width * media.height;
    if (area > 24_000_000) fail('page-area-limit', 'Tổng diện tích trang quá lớn. Hãy chia nhỏ mẫu PDF.');
    const cropped = Math.abs(crop.x - media.x) > EPS || Math.abs(crop.y - media.y) > EPS ||
      Math.abs(crop.width - media.width) > EPS || Math.abs(crop.height - media.height) > EPS;
    if (cropped) fail('cropped-base', 'Trang ' + pageNum + ' có nội dung ngoài vùng cắt. Hãy dùng bản PDF đã làm phẳng để tránh mang nội dung ẩn sang hồ sơ khác.');
    if (page.node.has(PDFName.of('AA'))) fail('interactive-pdf', 'Trang ' + pageNum + ' có hành động đặc biệt.');
    const unit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1;
    if (!finite(unit) || Math.abs(unit - 1) > EPS) fail('unsupported-user-unit', 'Tỉ lệ vật lý của trang PDF chưa được hỗ trợ.');
    const rawRotation = page.getRotation().angle;
    if (!finite(rawRotation) || rawRotation % 90 !== 0) fail('invalid-rotation', 'Góc xoay trang phải là bội số của 90 độ.');
    const rotation = ((rawRotation % 360) + 360) % 360;
    const annots=page.node.Annots();
    if(annots?.size()){
      // pdfme retains safe URI annotations on unrotated, uncropped originals; normalization drops
      // annotations, so a link on a page needing normalization is rejected instead of lost.
      if(rotation||media.x||media.y||!page.node.Contents())fail('annotations','Trang '+pageNum+' có liên kết và cần chuẩn hóa góc/xuất xứ. Hãy dùng bản PDF đã làm phẳng.');
      for(let j=0;j<annots.size();j++){
        const annot=annots.lookupMaybe(j,PDFDict);
        if(!annot||!isSafeLink(annot))fail('annotations','Trang '+pageNum+' có ghi chú, biểu mẫu hoặc liên kết không an toàn. Hãy dùng bản PDF đã làm phẳng.');
        const rect=annot?.lookupMaybe(PDFName.of('Rect'),PDFArray)?.asRectangle();
        if(!rect||![rect.x,rect.y,rect.width,rect.height].every(finite)||rect.width<=0||rect.height<=0||
          rect.x<crop.x-EPS||rect.y<crop.y-EPS||rect.x+rect.width>crop.x+crop.width+EPS||rect.y+rect.height>crop.y+crop.height+EPS){
          fail('annotations','Trang '+pageNum+' có vùng liên kết ngoài trang. Hãy dùng bản PDF đã làm phẳng.');
        }
      }
    }
    pages.push({ width: media.width, height: media.height, rotation, originX: media.x, originY: media.y, blank: !page.node.Contents(),hasLinks:!!annots?.size() });
  }
  return {doc, pages};
}

/**
 * Convert rotations into visible page transforms, without rasterizing original page content.
 * pdfme currently embeds CropBox but does not copy /Rotate. Normalize before editor sees the PDF.
 */
export async function createPdfTemplate(bytes: Uint8Array | ArrayBuffer): Promise<PdfTemplate> {
  const source = toPdfBytes(bytes);
  const { doc, pages } = await inspectPdf(source);
  let basePdf = source;
  const needsNormalization = pages.some(p => p.rotation !== 0 || p.blank || p.originX !== 0 || p.originY !== 0);
  if (needsNormalization) {
    if(pages.some(page=>page.hasLinks))fail('annotations','Mẫu có liên kết và trang cần chuẩn hóa. Hãy dùng bản PDF đã làm phẳng.');
    const normalized = await PDFDocument.create();
    for (const [index, page] of doc.getPages().entries()) {
      const p = pages[index]!;
      const swapped = p.rotation === 90 || p.rotation === 270;
      const target = normalized.addPage(swapped ? [p.height, p.width] : [p.width, p.height]);
      if (p.blank) {
        // An entirely blank page lacks Contents; embedding libraries reject it.
        target.drawRectangle({ x: 0, y: 0, width: 0, height: 0, opacity: 0 });
      } else {
        const embedded = await normalized.embedPage(page, {
          left: p.originX, bottom: p.originY, right: p.originX + p.width, top: p.originY + p.height,
        });
        const transform = p.rotation === 90 ? { x: 0, y: p.width, rotate: degrees(-90) } :
          p.rotation === 180 ? { x: p.width, y: p.height, rotate: degrees(180) } :
          p.rotation === 270 ? { x: p.height, y: 0, rotate: degrees(90) } :
          { x: 0, y: 0, rotate: degrees(0) };
        target.drawPage(embedded, transform);
      }
    }
    basePdf = Uint8Array.from(await normalized.save());
    if (basePdf.byteLength > MAX_PDF_TEMPLATE_BYTES) fail('size-limit', 'Mẫu PDF sau chuẩn hóa lớn hơn 40 MB.');
  }
  return { basePdf, schemas: pages.map(() => []), };
}
export async function readPdfTemplate(file: File): Promise<PdfTemplate> {
  if (file.size > MAX_PDF_TEMPLATE_BYTES) fail('size-limit', 'Mẫu PDF lớn hơn 40 MB.');
  return createPdfTemplate(await file.arrayBuffer());
}
export function createBlankPdfTemplate(width: number = 210, height: number = 297): PdfTemplate {
  if (![width,height].every(n => finite(n) && n > 0 && n <= 800)) throw new Error('Kích thước trang không hợp lệ.');
  return { basePdf: { width, height, padding: [0,0,0,0] }, schemas: [[]] };
}
export function getPdfFields(template: PdfTemplate): PdfField[] {
  const result: PdfField[] = [];
  template.schemas.forEach((page, pageIndex) => page.forEach(schema => {
    if (!schema.readOnly) result.push({ id: schema.name, label: schema.name, page: pageIndex + 1,
      number: result.length + 1, type: schema.type, required: !!schema.required });
  }));
  return result;
}

type PageSize = {width: number; height: number};
const geometryCache = new WeakMap<object, Promise<PageSize[]>>();
export async function getPageSizes(template: PdfTemplate): Promise<PageSize[]> {
  const base = template.basePdf;
  if (isBlankPdf(base)) {
    if (![base.width,base.height].every(n => finite(n) && n > 0 && n <= 800)) fail('invalid-page-size', 'Kích thước trang không hợp lệ.');
    if (base.staticSchema?.length) fail('static-schema', 'Mẫu tĩnh chưa được hỗ trợ.');
    return template.schemas.map(() => ({width:base.width,height:base.height}));
  }
  const compute = async (): Promise<PageSize[]> => {
    const {pages} = await inspectPdf(toPdfBytes(base));
    if (pages.some(page => page.rotation || page.blank || page.originX || page.originY)) {
      fail('normalization-required', 'Mẫu PDF chưa chuẩn hóa. Hãy nhập từ file PDF lại trong ứng dụng.');
    }
    return pages.map(p => ({width:pt2mm(p.width),height:pt2mm(p.height)}));
  };
  if (typeof base !== 'string' && typeof base === 'object' && base !== null) {
    let promise = geometryCache.get(base);
    if (!promise) {
      promise = compute().catch(error => { geometryCache.delete(base); throw error; });
      geometryCache.set(base, promise);
    }
    return promise;
  }
  return compute();
}

/** Programmatic add helps keyboard/touch workflows and keeps unique IDs. */
export async function addPdfField(template:PdfTemplate,type:'text'|'image'|'qrcode',pageIndex:number=0):Promise<PdfTemplate> {
  const sizes=await getPageSizes(template);
  const size=sizes[pageIndex];
  if(!size||!template.schemas[pageIndex])throw new Error('Không tìm thấy trang để đặt trường.');
  const fields=template.schemas.flat();
  if(fields.length>=MAX_PDF_FIELDS)throw new Error('Mẫu chỉ hỗ trợ tối đa 200 trường.');
  const used=new Set(fields.map(f=>f.name));
  let num=fields.length+1;
  let name:string;
  do{name='Truong_'+String(num++).padStart(2,'0');}while(used.has(name));
  const plugin=type==='text'?pdfPlugins.Text:type==='image'?pdfPlugins.Image:pdfPlugins['QR code'];
  const source=plugin.propPanel.defaultSchema;
  const width=Math.min(source.width,Math.max(0,size.width-2));
  const height=type==='qrcode'?Math.min(width,source.height,Math.max(0,size.height-2)):Math.min(source.height,Math.max(0,size.height-2));
  if(width<4||height<4)throw new Error('Trang quá nhỏ để đặt trường.');
  // Offset subsequent fields so repeat clicks do not create fully overlapping targets.
  const already=template.schemas[pageIndex]!.length;
  const x=Math.min(10+already*5,Math.max(0,size.width-width));
  const y=Math.min(10+already*15,Math.max(0,size.height-height));
  const added:Schema={...source,name,position:{x,y},width:type==='qrcode'?height:width,height};
  return {...template,schemas:template.schemas.map((page,index)=>index===pageIndex?[...page,added]:page)};
}

const fieldTypes = new Set(['text','image','qrcode']);
const blockedNames = new Set(['__proto__','constructor','prototype','toString','valueOf','hasOwnProperty','isPrototypeOf','propertyIsEnumerable','toLocaleString','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__','totalPages','currentPage']);
function geometryInside(field: Schema, size: PageSize): boolean {
  const {x,y}=field.position;
  if (![x,y,field.width,field.height].every(finite) || field.width <= 0 || field.height <= 0) return false;
  // Conservative bounding box for arbitrary UI-rotated fields, around the box's center.
  const radians = (field.rotate ?? 0) * Math.PI / 180;
  if (!finite(radians)) return false;
  const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians));
  const bw = field.width*c + field.height*s, bh=field.width*s + field.height*c;
  const cx=x+field.width/2, cy=y+field.height/2;
  return cx-bw/2 >= -EPS && cy-bh/2 >= -EPS && cx+bw/2 <= size.width+EPS && cy+bh/2 <= size.height+EPS;
}
/** Move exactly one editable field, preserving its identity and staying within the rotated page bounds. */
export async function nudgePdfField(template:PdfTemplate,fieldId:string,dx:number,dy:number):Promise<PdfTemplate>{
  if(![dx,dy].every(v=>finite(v)&&Math.abs(v)<=10))throw new Error('Bước dịch chuyển không hợp lệ.');
  const matches=template.schemas.flatMap((page,pageIndex)=>page.map((schema,fieldIndex)=>({schema,pageIndex,fieldIndex})).filter(x=>x.schema.name===fieldId));
  if(matches.length!==1||matches[0]!.schema.readOnly)throw new Error('Không xác định được một trường có thể chỉnh sửa.');
  const {schema,pageIndex,fieldIndex}=matches[0]!;
  const size=(await getPageSizes(template))[pageIndex];
  if(!size||![schema.position.x,schema.position.y,schema.width,schema.height].every(finite)||schema.width<=0||schema.height<=0)throw new Error('Vị trí của trường không hợp lệ.');
  const radians=(schema.rotate??0)*Math.PI/180;
  if(!finite(radians))throw new Error('Góc xoay không hợp lệ.');
  const c=Math.abs(Math.cos(radians)),sin=Math.abs(Math.sin(radians));
  const bw=schema.width*c+schema.height*sin,bh=schema.width*sin+schema.height*c;
  if(bw>size.width+EPS||bh>size.height+EPS)throw new Error('Trường quá lớn để dịch chuyển trong trang.');
  const minX=Math.max(0,(bw-schema.width)/2),minY=Math.max(0,(bh-schema.height)/2);
  const maxX=Math.min(size.width-schema.width,size.width-(bw+schema.width)/2);
  const maxY=Math.min(size.height-schema.height,size.height-(bh+schema.height)/2);
  if(maxX<minX-EPS||maxY<minY-EPS)throw new Error('Không đủ vùng trang để dịch chuyển.');
  const position={x:Math.max(minX,Math.min(maxX,schema.position.x+dx)),y:Math.max(minY,Math.min(maxY,schema.position.y+dy))};
  if(position.x===schema.position.x&&position.y===schema.position.y)return template;
  const moved={...schema,position};
  if(!geometryInside(moved,size))throw new Error('Vị trí mới nằm ngoài trang.');
  return {...template,schemas:template.schemas.map((page,i)=>i===pageIndex?page.map((f,j)=>j===fieldIndex?moved:f):page)};
}

function checkTemplateFields(template: PdfTemplate, sizes: PageSize[]): PdfIssue[] {
  const issues: PdfIssue[] = [];
  if (template.schemas.length !== sizes.length) issues.push(issue('page-count', 'Số trang của mẫu và số trang trường điền không khớp.'));
  if (template.schemas.length > MAX_PDF_TEMPLATE_PAGES) issues.push(issue('page-limit', 'Mẫu chỉ hỗ trợ tối đa 30 trang.'));
  const seen = new Set<string>();
  const count = template.schemas.reduce((sum, page) => sum + page.length, 0);
  if (!count) issues.push(issue('no-fields', 'Hãy đặt ít nhất một trường dữ liệu vào mẫu.'));
  if (count > MAX_PDF_FIELDS) issues.push(issue('field-limit', 'Mẫu chỉ hỗ trợ tối đa 200 trường.'));
  template.schemas.forEach((page, pageIndex) => page.forEach(schema => {
    const n = pageIndex+1, id = schema.name;
    if (!id?.trim() || id !== id.trim() || id.length > 120 || /[\u0000-\u001f\u007f]/u.test(id) || blockedNames.has(id)) {
      issues.push(issue('invalid-field-id','Tên trường không hợp lệ.',id,n));
    } else if (seen.has(id)) issues.push(issue('duplicate-field-id','Tên trường bị trùng. Dùng tên riêng cho mỗi vị trí, sau đó liên kết cùng cột nếu cần.',id,n));
    seen.add(id);
    if (!fieldTypes.has(schema.type)) issues.push(issue('unsupported-field-type','Loại trường này chưa được hỗ trợ.',id,n));
    if (schema.readOnly) issues.push(issue('static-field','Không dùng trường chỉ đọc. Chọn giá trị cố định khi liên kết dữ liệu.',id,n));
    if (schema.opacity !== undefined && (!finite(schema.opacity) || schema.opacity < 0.1 || schema.opacity > 1)) issues.push(issue('invisible-field','Độ trong suốt của trường không hợp lệ hoặc quá mờ.',id,n));
    if (!sizes[pageIndex] || !geometryInside(schema,sizes[pageIndex]!)) issues.push(issue('outside-page','Trường nằm ngoài trang hoặc có kích thước không hợp lệ.',id,n));
    if (schema.type === 'text') {
      const fontSize = Number(schema.fontSize ?? 12);
      const lineHeight = Number(schema.lineHeight ?? 1);
      if (!finite(fontSize) || fontSize < 4 || fontSize > 180 || !finite(lineHeight) || lineHeight <= 0 || lineHeight > 5) {
        issues.push(issue('invalid-text-style','Cỡ chữ hoặc khoảng dòng không hợp lệ.',id,n));
      }
      const color = String(schema.fontColor ?? '#202328');
      if (!/^#[0-9a-fA-F]{6}$/u.test(color)) issues.push(issue('invalid-text-color','Màu chữ phải là màu hex RGB không trong suốt.',id,n));
      if (schema.dynamicFontSize) {
        const d=schema.dynamicFontSize as {min?:number;max?:number};
        if (![d.min,d.max].every(value=>typeof value==='number'&&finite(value)&&value>=4&&value<=180) || d.min!>d.max!) {
          issues.push(issue('invalid-font-scale','Khoảng cỡ chữ tự động không hợp lệ.',id,n));
        }
      }
      if (!contentBox(schema)) issues.push(issue('invalid-text-box','Khoảng đệm hoặc viền chiếm toàn bộ vùng điền.',id,n));
      const spacing=Number(schema.characterSpacing??0);
      if(!finite(spacing)||spacing<-10||spacing>100)issues.push(issue('invalid-character-spacing','Khoảng cách ký tự không hợp lệ.',id,n));
      if (schema.textFormat === 'inline-markdown') issues.push(issue('markdown','Nội dung có định dạng Markdown chưa được hỗ trợ.',id,n));
    }
  }));
  return issues;
}
export async function validatePdfTemplate(template: PdfTemplate): Promise<PdfIssue[]> {
  try {
    checkTemplate(template);
    return checkTemplateFields(template, await getPageSizes(template));
  } catch (error) {
    return [issue(error instanceof PdfTemplateError ? error.code : 'invalid-template',
      error instanceof PdfTemplateError ? error.message : 'Không thể xác minh cấu trúc mẫu PDF.')];
  }
}

function isSupportedText(value: string): boolean {
  for (const ch of value.normalize('NFC')) {
    const cp=ch.codePointAt(0)!;
    if (cp===10 || cp===13) continue;
    if (!notoRanges.some(([start,end])=>cp>=start!&&cp<=end!)) return false;
  }
  return true;
}
function contentBox(schema:Schema):{width:number;height:number}|null {
  let x=0,y=0;
  for(const source of [schema.padding,schema.borderWidth]){
    if(source===undefined)continue;
    if(!source||typeof source!=='object')return null;
    const side=source as Record<string,unknown>;
    for(const name of ['left','right','top','bottom']){
      const n=side[name]??0;
      if(typeof n!=='number'||!finite(n)||n<0)return null;
      if(name==='left'||name==='right')x+=n;else y+=n;
    }
  }
  return schema.width-x>0&&schema.height-y>0?{width:schema.width-x,height:schema.height-y}:null;
}
const advanceMap:Record<string,number>=notoAdvances;
function widestGraphemeMm(value:string,fontSize:number,spacing:number):number {
  const normalized=value.normalize('NFC').replace(/\r?\n/g,'');
  const graphemes=typeof Intl.Segmenter==='function'
    ? Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(normalized),part=>part.segment)
    : Array.from(normalized);
  let max=0;
  for (const cluster of graphemes){
    const cps=Array.from(cluster);
    const width=cps.reduce((n,char)=>n+(advanceMap[String(char.codePointAt(0))]??0),0)*fontSize
      +Math.max(0,cluster.length-1)*Math.max(0,spacing);
    max=Math.max(max,width);
  }
  return pt2mm(max);
}
export function isSafePdfImageData(value: string): boolean {
  // Strictly local PNG/JPEG data URL; no remote URL or active SVG/HTML.
  const match = /^data:image\/(png|jpeg|jpg);base64,([a-zA-Z0-9+/]+={0,2})$/u.exec(value);
  if (!match || value.length > MAX_IMAGE_ENCODED) return false;
  const safeSize=(width:number,height:number)=>width>0&&height>0&&width<=6000&&height<=6000&&width*height<=12_000_000;
  try {
    const payload=match[2]!;
    if(match[1]==='png'){
      const header=atob(payload.slice(0,36));
      if(!header.startsWith('\x89PNG\r\n\x1a\n')||header.slice(12,16)!=='IHDR'||header.length<24)return false;
      const u32=(i:number)=>((header.charCodeAt(i)*256+header.charCodeAt(i+1))*256+header.charCodeAt(i+2))*256+header.charCodeAt(i+3);
      return safeSize(u32(16),u32(20));
    }
    const binary=atob(payload);
    const byte=(i:number)=>binary.charCodeAt(i);
    if(byte(0)!==255||byte(1)!==216)return false;
    // Parse JPEG segment lengths, stopping on a start-of-frame marker before scan data.
    for(let i=2;i+3<binary.length;){
      if(byte(i++)!==255)return false;
      while(i<binary.length&&byte(i)===255)i++;
      const marker=byte(i++);
      if(marker===0xda||marker===0xd9||marker===0x00)return false;
      if(marker===0xd8||marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
      const length=byte(i)*256+byte(i+1);
      if(length<2||i+length>binary.length)return false;
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
        if(length<7)return false;
        const height=byte(i+3)*256+byte(i+4),width=byte(i+5)*256+byte(i+6);
        return safeSize(width,height);
      }
      i+=length;
    }
    return false;
  } catch { return false; }
}
const normalizedSchema = (schema: Schema): Schema => schema.type === 'text' ? {
  ...schema, fontName: PDF_FONT_NAME, textFormat: 'plain',
  overflow: 'visible', fontSize: schema.fontSize ?? 12, lineHeight: schema.lineHeight ?? 1.2,
} : schema.type==='image' && schema.content && !isSafePdfImageData(schema.content) ? {...schema,content:''} : schema;
export function normalizePdfTemplate(template: PdfTemplate): PdfTemplate {
  if(typeof template.basePdf==='string'&&!template.basePdf.startsWith('data:application/pdf;base64,')){
    fail('remote-base','Chỉ hỗ trợ mẫu PDF tải từ thiết bị.');
  }
  return {...template,schemas:template.schemas.map(page=>page.map(normalizedSchema))};
}

export async function validatePdfInputs(template: PdfTemplate, values: Record<string,string>, options: PdfOptions = {}): Promise<PdfIssue[]> {
  throwIfAborted(options.signal);
  const issues = await validatePdfTemplate(template);
  if (issues.some(i=>i.severity==='error')) return issues;
  const font = await getPdfFont(options.fontBytes);
  const cache = new Map<string|number,unknown>();
  for (const [pageIndex,page] of template.schemas.entries()) for (const schema of page) {
    throwIfAborted(options.signal);
    const id=schema.name, n=pageIndex+1;
    if (!Object.prototype.hasOwnProperty.call(values,id) || typeof values[id]!=='string') {
      issues.push(issue('unmapped','Trường chưa được liên kết dữ liệu.',id,n)); continue;
    }
    const value=values[id]!;
    if (schema.required && !value.trim()) {
      issues.push(issue('required','Trường bắt buộc đang trống.',id,n)); continue;
    }
    if (!value) continue;
    if (schema.type==='text') {
      if (value.length>20000) { issues.push(issue('text-limit','Nội dung trường quá dài.',id,n)); continue; }
      if (!isSupportedText(value)) { issues.push(issue('unsupported-glyph','Nội dung chứa ký tự không có trong font Noto Sans.',id,n)); continue; }
      try {
        const textSchema=normalizedSchema(schema) as Parameters<typeof measureTextHeight>[0]['schema'];
        const box=contentBox(textSchema);
        const dynamic=textSchema.dynamicFontSize;
        const maxSize=dynamic?dynamic.max:(textSchema.fontSize??12);
        if(!box||widestGraphemeMm(value,maxSize,textSchema.characterSpacing??0)>box.width+EPS){
          issues.push(issue('text-overflow','Ký tự không vừa chiều rộng vùng điền.',id,n));continue;
        }
        const needed=await measureTextHeight({value:value.normalize('NFC'),schema:textSchema,font,_cache:cache});
        if (!finite(needed) || needed>schema.height+EPS) {
          issues.push(issue('text-overflow','Nội dung tràn khung. Tăng chiều cao/rộng hoặc giảm cỡ chữ.',id,n));
        }
      } catch { issues.push(issue('font-measure','Không xác minh được kích thước chữ.',id,n)); }
    } else if (schema.type==='image' && !isSafePdfImageData(value)) {
      issues.push(issue('invalid-image','Ảnh phải là PNG/JPEG cục bộ, tối đa khoảng 7 MB và 12 MP, không phải đường dẫn.',id,n));
    } else if (schema.type==='qrcode' && value.length>1000) {
      issues.push(issue('qr-limit','Nội dung QR quá dài.',id,n));
    }
  }
  return issues;
}

export async function generatePdf(template: PdfTemplate, values: Record<string,string>, options: PdfOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const issues=await validatePdfInputs(template,values,options);
  const errors=issues.filter(i=>i.severity==='error');
  if (errors.length) throw new Error(errors.map(i=>(i.fieldId? i.fieldId + ': ':'')+i.message).join(' | '));
  throwIfAborted(options.signal);
  const inputs:Record<string,string>=Object.create(null);
  for (const field of getPdfFields(template)) {
    inputs[field.id] = field.type==='text' ? values[field.id]!.normalize('NFC') : values[field.id]!;
  }
  const bytes=await generate({template:normalizePdfTemplate(template),inputs:[inputs],
    options:{font:await getPdfFont(options.fontBytes),author:'Hepi Merge',creator:'Hepi Merge',producer:'Hepi Merge'},plugins:pdfPlugins});
  throwIfAborted(options.signal);
  const checked=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
  if (checked.getPageCount()!==template.schemas.length || checked.isEncrypted) throw new Error('Số trang PDF xuất không khớp với mẫu.');
  return bytes.buffer instanceof ArrayBuffer?new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength):Uint8Array.from(bytes);
}
