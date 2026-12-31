import {Fragment,useEffect,useMemo,useRef,useState} from 'react';
import {markDocxRange,MAX_DOCX_FIELDS,type DocxField,type DocxParagraph,type DocxTemplate} from './index';
import {rangesOverlap,selectionOffsets,splitDocxParagraph} from './editor-model';
import './docx-editor.css';

export type DocxEditorProps={
  template:DocxTemplate;
  fields:DocxField[];
  onFieldsChange:(fields:DocxField[])=>void;
  values?:Record<string,string>;
  mode?:'edit'|'preview';
};

const PAGE_SIZE=80;
function partLabel(part:string) {
  if(part==='word/document.xml') return 'Nội dung chính';
  if(part.startsWith('word/header')) return 'Đầu trang '+(part.match(/\d+/)?.[0]??'');
  if(part.startsWith('word/footer')) return 'Cuối trang '+(part.match(/\d+/)?.[0]??'');
  return part.includes('footnotes')?'Chú thích cuối trang':'Chú thích cuối tài liệu';
}
function paragraphLabel(p:DocxParagraph) {
  return `${partLabel(p.part)} · Đoạn ${p.index+1}${p.table?' · Ô bảng':''}`;
}

export function DocxEditor({template,fields,onFieldsChange,values,mode='edit'}:DocxEditorProps) {
  const paragraphs=useMemo(()=>template.paragraphs.filter(p=>p.text.length>0),[template.paragraphs]);
  const [page,setPage]=useState(0);
  const [activeId,setActiveId]=useState('');
  const [start,setStart]=useState('0');
  const [end,setEnd]=useState('0');
  const [label,setLabel]=useState('');
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const area=useRef<HTMLTextAreaElement>(null);
  const editorRoot=useRef<HTMLDivElement>(null);
  const active=paragraphs.find(p=>p.id===activeId);
  const pages=Math.max(1,Math.ceil(paragraphs.length/PAGE_SIZE));
  const currentPage=Math.min(page,pages-1);
  const visible=paragraphs.slice(currentPage*PAGE_SIZE,(currentPage+1)*PAGE_SIZE);
  const startNumber=start.trim()===''?Number.NaN:Number(start);
  const endNumber=end.trim()===''?Number.NaN:Number(end);
  const draftValid=!!active&&Number.isInteger(startNumber)&&Number.isInteger(endNumber)&&startNumber>=0&&endNumber<=active.text.length&&startNumber<endNumber;
  const selectedText=draftValid?active!.text.slice(startNumber,endNumber):'';
  const stale=fields.some(f=>f.fingerprint!==template.fingerprint);

  useEffect(()=>{
    const p=paragraphs.find(p=>p.selectable);
    setActiveId(p?.id??'');
    setStart('0');setEnd('0');setLabel('');setError('');setStatus('');
    setPage(p?Math.floor(paragraphs.indexOf(p)/PAGE_SIZE):0);
  },[template.fingerprint]); // Reset only when source changes, not when a mark or values change.

  function choose(p:DocxParagraph,range?:{start:number;end:number}) {
    if(mode==='preview') return;
    setActiveId(p.id);setStart(String(range?.start??0));setEnd(String(range?.end??0));
    setLabel('');setError('');setStatus('');
  }

  function capture(element:HTMLElement,p:DocxParagraph){
    if(mode==='preview') return;
    const selection=element.ownerDocument.getSelection();
    const offsets=selectionOffsets(element,selection);
    if(offsets) choose(p,offsets);
    // Multi-paragraph native selection is intentionally unsupported.
    else if(selection&& !selection.isCollapsed&&editorRoot.current?.contains(selection.anchorNode)) {
      setError('Chỉ bôi chọn văn bản trong một đoạn; không chọn qua nhiều đoạn.');
    }
  }

  function add(){
    if(!active||!draftValid){setError('Hãy chọn một vùng văn bản hợp lệ.');return;}
    if(fields.length>=MAX_DOCX_FIELDS){setError('Đã đạt giới hạn 512 vùng.');return;}
    try {
      const marker=markDocxRange(template,active.id,startNumber,endNumber,label.trim()||undefined);
      if(fields.some(field=>rangesOverlap(marker,field))) throw new Error('Vùng mới trùng hoặc chồng lên một vùng đã đánh dấu.');
      onFieldsChange([...fields,marker]);
      setError('');setStatus(`Đã đánh dấu vùng ${fields.length+1}.`);setLabel('');
    } catch(e){setError(e instanceof Error?e.message:'Không thể đánh dấu vùng.');}
  }
  function remove(field:DocxField){
    onFieldsChange(fields.filter(item=>item.id!==field.id));
    setError('');setStatus(`Đã bỏ vùng ${field.label}.`);
  }

  return <div className="hepi-docx-editor" ref={editorRoot}>
    <div className="hepi-docx-note">
      <strong>{mode==='edit'?'Đánh dấu vùng DOCX':'Đối chiếu nội dung DOCX'}</strong>
      <span>{mode==='edit'?'Bôi chọn chữ trong một đoạn để nhập vị trí; hoặc chọn đoạn rồi dùng ô văn bản và chỉ số bên dưới.':'Giá trị hiển thị thay đúng vùng đã đánh dấu.'}</span>
      <span>Đây là xem trước văn bản, không mô phỏng chính xác bố cục trang Word.</span>
    </div>

    {stale&&<p className="hepi-docx-alert" role="alert">Có vùng từ mẫu cũ. Hãy xóa và đánh dấu lại.</p>}
    {mode==='edit'&&template.warnings.map((warning,index)=><p className="hepi-docx-warning" key={index}>{warning}</p>)}

    {mode==='edit'&&<div className="hepi-docx-mark-panel">
      <div className="hepi-docx-control-row">
        <label>Đoạn đang chọn<select value={activeId} aria-label="Chọn đoạn DOCX" onChange={event=>{
          const p=paragraphs.find(item=>item.id===event.target.value);
          if(p){choose(p);setPage(Math.floor(paragraphs.indexOf(p)/PAGE_SIZE));}
        }}>
          <option value="">Chọn một đoạn</option>
          {paragraphs.filter(p=>p.selectable).map(p=><option key={p.id} value={p.id}>{paragraphLabel(p)}</option>)}
        </select></label>
        <label>Tên vùng (tùy chọn)<input maxLength={100} value={label} onChange={e=>setLabel(e.target.value)} placeholder="Ví dụ: Họ tên"/></label>
      </div>
      {active&&<label className="hepi-docx-textarea-label">Bôi chọn bằng chuột hoặc bàn phím tại đây
        <textarea ref={area} aria-label="Văn bản đoạn đang chọn" rows={3} readOnly value={active.text}
          onSelect={event=>{
            const element=event.currentTarget;
            if(element.selectionStart!==element.selectionEnd){
              setStart(String(element.selectionStart));setEnd(String(element.selectionEnd));setError('');setStatus('');
            }
          }}/>
      </label>}
      <div className="hepi-docx-control-row range">
        <label>Vị trí bắt đầu<input aria-label="Vị trí bắt đầu" type="number" min={0} max={active?.text.length??0} step={1} value={start} onChange={e=>setStart(e.target.value)}/></label>
        <label>Vị trí kết thúc<input aria-label="Vị trí kết thúc" type="number" min={0} max={active?.text.length??0} step={1} value={end} onChange={e=>setEnd(e.target.value)}/></label>
        <button className="hepi-docx-primary" type="button" disabled={!draftValid||stale} onClick={add}>Đánh dấu vùng</button>
      </div>
      <div className="hepi-docx-selection" aria-live="polite">
        {selectedText?<><span>Đang chọn:</span> <strong>{selectedText}</strong></>:<span>Chưa chọn vùng văn bản.</span>}
      </div>
      {error&&<p className="hepi-docx-alert" role="alert">{error}</p>}
      {status&&<p className="hepi-docx-status" role="status">{status}</p>}
    </div>}

    <div className="hepi-docx-paging">
      <span>{paragraphs.length?currentPage*PAGE_SIZE+1:0}–{Math.min((currentPage+1)*PAGE_SIZE,paragraphs.length)} / {paragraphs.length} đoạn</span>
      <div><button type="button" disabled={!currentPage} onClick={()=>setPage(p=>Math.max(0,p-1))}>Trước</button>
      <button type="button" disabled={currentPage+1>=pages} onClick={()=>setPage(p=>Math.min(pages-1,p+1))}>Sau</button></div>
    </div>

    <div className="hepi-docx-paper" aria-label="Nội dung các đoạn DOCX">
      {!visible.length&&<p className="hepi-docx-note">Không có đoạn văn bản để hiển thị.</p>}
      {visible.map((paragraph,index)=>{
        const showPart=index===0||visible[index-1]?.part!==paragraph.part;
        const {pieces,invalid}=splitDocxParagraph(paragraph,fields,mode,values);
        return <Fragment key={paragraph.id}>
          {showPart&&<h3>{partLabel(paragraph.part)}</h3>}
          <article className={'hepi-docx-paragraph'+(activeId===paragraph.id&&mode==='edit'?' active':'')}>
            <div className="hepi-docx-paragraph-meta">
              <span>Đoạn {paragraph.index+1}{paragraph.table?' · Ô bảng':''}</span>
              {mode==='edit'&&(paragraph.selectable?<button type="button" onClick={()=>choose(paragraph)} aria-label={`Chọn ${paragraphLabel(paragraph)}`}>Chọn đoạn</button>:<span>{paragraph.blockedReason||'Chỉ xem'}</span>)}
            </div>
            {invalid&&<p className="hepi-docx-alert">Vùng đánh dấu không còn khớp.</p>}
            <div className="hepi-docx-paragraph-text" data-paragraph-id={paragraph.id}
              onMouseUp={event=>capture(event.currentTarget,paragraph)} onTouchEnd={event=>capture(event.currentTarget,paragraph)}>
              {pieces.map((piece,i)=>piece.kind==='text'?<Fragment key={i}>{piece.text}</Fragment>:
                <span key={piece.field?.id??i} className={mode==='edit'?'hepi-docx-marker':piece.missing?'hepi-docx-unbound':'hepi-docx-replacement'}
                  data-mark-number={mode==='edit'?piece.number:undefined} title={piece.field?.label}>{piece.text}</span>)}
            </div>
          </article>
        </Fragment>
      })}
    </div>

    {mode==='edit'&&<section className="hepi-docx-fields">
      <strong>Vùng đã đánh dấu ({fields.length})</strong>
      {!fields.length&&<p className="hepi-docx-note">Chưa có vùng. Dấu { '{tên_trường}' } có sẵn trong mẫu được nhận diện tự động.</p>}
      {fields.map((field,index)=><div className="hepi-docx-field" key={field.id}>
        <span className="hepi-docx-number">{index+1}</span>
        <div><b>{field.label}</b><span>{field.expectedText}</span></div>
        <button type="button" aria-label={`Xóa vùng ${index+1} ${field.label}`} onClick={()=>remove(field)}>Xóa</button>
      </div>)}
    </section>}
  </div>;
}

export default DocxEditor;
