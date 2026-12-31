import type {PdfTemplate} from './pdf';
import type {DocxField,DocxTemplate} from './docx';
import type {FieldBinding} from './contracts';

type DocxPosition=Pick<DocxField,'id'|'label'|'paragraphId'|'start'|'end'|'kind'>;
export type LightLayout={kind:'pdf';signature:string;schemas:PdfTemplate['schemas']}|{kind:'docx';signature:string;positions:DocxPosition[]};
const maxBytes=256*1024;
export async function pdfSignature(base:PdfTemplate['basePdf']):Promise<string>{
 const bytes=base instanceof Uint8Array?Uint8Array.from(base):base instanceof ArrayBuffer?new Uint8Array(base):new TextEncoder().encode(JSON.stringify(base));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
const properties=['name','type','position','width','height','rotate','opacity','required','fontName','fontSize','fontColor','backgroundColor','alignment','verticalAlignment','lineHeight','characterSpacing','strikethrough','underline','dynamicFontSize','textDirection','borderColor','borderWidth','padding','textFormat','color','qrcode'] as const;
export function pdfLayout(template:PdfTemplate,signature:string):LightLayout {
 // Never persist static text, embedded images, or the original PDF bytes.
 const schemas=template.schemas.map(page=>page.filter(f=>!f.readOnly).map(f=>{
  const result:Record<string,unknown>={content:'',readOnly:false};
  for(const key of properties)if(Object.hasOwn(f,key))result[key]=structuredClone((f as unknown as Record<string,unknown>)[key]);
  return result as unknown as PdfTemplate['schemas'][number][number];
 }));
 return limit({kind:'pdf',signature,schemas});
}
export function docxLayout(template:DocxTemplate,fields:DocxField[]):LightLayout {
 return limit({kind:'docx',signature:template.fingerprint,positions:fields.map(({id,label,paragraphId,start,end,kind})=>({id,label,paragraphId,start,end,kind}))});
}
function limit<T extends LightLayout>(layout:T):T {
 if(new TextEncoder().encode(JSON.stringify(layout)).length>maxBytes)throw new Error('Cấu hình mẫu vượt 256 KB.');
 return layout;
}
export function restorePdfLayout(layout:LightLayout,template:PdfTemplate,signature:string):PdfTemplate|null{
 if(layout.kind!=='pdf'||layout.signature!==signature||layout.schemas.length!==template.schemas.length)return null;
 return {...template,schemas:structuredClone(layout.schemas)};
}
export function restoreDocxLayout(layout:LightLayout,template:DocxTemplate):DocxField[]|null{
 if(layout.kind!=='docx'||layout.signature!==template.fingerprint)return null;
 const positions=layout.positions.map(p=>{
  const paragraph=template.paragraphs.find(x=>x.id===p.paragraphId);
  if(!paragraph||p.start<0||p.end<=p.start||!paragraph.selectableRanges.some(r=>p.start>=r.start&&p.end<=r.end))return null;
  return {...p,expectedText:paragraph.text.slice(p.start,p.end),fingerprint:template.fingerprint};
 });
 return positions.some(p=>p===null)?null:positions as DocxField[];
}
export function compatibleBindings(bindings:FieldBinding[],fieldIds:string[],columns?:string[]):FieldBinding[]{
 return bindings.filter(b=>fieldIds.includes(b.fieldId)&&(!columns||columns.includes(b.column)));
}
export function checkLightPresetSize(config:unknown){
 if(new TextEncoder().encode(JSON.stringify(config)).length>maxBytes)throw new Error('Cấu hình mẫu vượt 256 KB.');
}
