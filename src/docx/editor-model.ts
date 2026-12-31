import type {DocxField,DocxParagraph} from './index';

export type DocxTextPiece={kind:'text'|'field';text:string;field?:DocxField;number?:number;missing?:boolean};
export function rangesOverlap(a:Pick<DocxField,'paragraphId'|'start'|'end'>,b:Pick<DocxField,'paragraphId'|'start'|'end'>):boolean {
  return a.paragraphId===b.paragraphId&&a.start<b.end&&a.end>b.start;
}
/** Keeps text exact in edit mode and substitutes only explicitly marked ranges in preview. */
export function splitDocxParagraph(paragraph:DocxParagraph,fields:readonly DocxField[],mode:'edit'|'preview',values?:Readonly<Record<string,string>>):{pieces:DocxTextPiece[];invalid:boolean} {
  const indexed=fields.map((field,index)=>({field,number:index+1})).filter(item=>item.field.paragraphId===paragraph.id).sort((a,b)=>a.field.start-b.field.start);
  let pos=0;
  let invalid=false;
  const pieces:DocxTextPiece[]=[];
  for(const {field,number} of indexed) {
    const {start,end}=field;
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<pos||end<=start||end>paragraph.text.length||paragraph.text.slice(start,end)!==field.expectedText) {
      invalid=true;
      continue;
    }
    if(pos<start) pieces.push({kind:'text',text:paragraph.text.slice(pos,start)});
    const missing=mode==='preview'&&(!values||!Object.hasOwn(values,field.id));
    const text=mode==='edit'?field.expectedText:missing?'⟨Chưa liên kết⟩':values![field.id];
    pieces.push({kind:'field',text,field,number,missing});
    pos=end;
  }
  if(pos<paragraph.text.length) pieces.push({kind:'text',text:paragraph.text.slice(pos)});
  return {pieces,invalid};
}

/** Read a Range only when both endpoints belong to the exact rendered paragraph. */
export function selectionOffsets(container:HTMLElement,selection:Selection|null):{start:number;end:number}|null {
  if(!selection||selection.rangeCount!==1||selection.isCollapsed) return null;
  const range=selection.getRangeAt(0);
  if(!container.contains(range.startContainer)||!container.contains(range.endContainer)) return null;
  const prefix=container.ownerDocument.createRange();
  prefix.selectNodeContents(container);
  prefix.setEnd(range.startContainer,range.startOffset);
  const start=prefix.toString().length;
  const end=start+range.toString().length;
  return end>start?{start,end}:null;
}
