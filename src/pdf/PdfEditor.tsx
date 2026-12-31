import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Designer, Viewer } from '@pdfme/ui';
import type { UIOptions } from '@pdfme/common';
import { addPdfField, nudgePdfField, getPdfFields, getPageSizes, getPdfFont, isSafePdfImageData, normalizePdfTemplate, pdfPlugins, validatePdfInputs, type PdfIssue, type PdfTemplate } from './engine';
import './pdf-editor.css';
import {nearestAlignment} from './smart-align';

export interface PdfEditorProps {
  template: PdfTemplate;
  onChange: (template: PdfTemplate) => void;
  inputs?: Record<string,string>;
  mode?: 'edit' | 'preview';
  onFieldSelect?: (fieldId: string | null) => void;
  height?: number | string;
  className?: string;
  showValidation?:boolean;
}
type Instance = Designer | Viewer;
const isDesigner = (instance: Instance): instance is Designer => 'onChangeTemplate' in instance;
const isViewer = (instance: Instance): instance is Viewer => 'setInputs' in instance;
function describeError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Không thể mở trình thiết kế PDF.';
}
const emptyValues: Record<string,string> = {};
const stableInput = (template: PdfTemplate, input?: Record<string,string>):Record<string,string> => {
  const safe:Record<string,string> = Object.create(null);
  for (const field of getPdfFields(template)) {
    const value=input && Object.prototype.hasOwnProperty.call(input,field.id) && typeof input[field.id]==='string' ? input[field.id] : '';
    safe[field.id] = field.type==='image'&&!isSafePdfImageData(value)?'':value;
  }
  return safe;
};

export function PdfEditor({template, onChange, inputs, mode='edit', onFieldSelect, height=620, className,showValidation=true}:PdfEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<Instance|null>(null);
  const latestTemplate = useRef(template);
  const latestInputs = useRef(inputs);
  const callback = useRef(onChange);
  const selectedCallback = useRef(onFieldSelect);
  const emitted = useRef<PdfTemplate|null>(null);
  const applied = useRef<PdfTemplate|null>(null);
  const [status,setStatus]=useState<'loading'|'ready'|'error'>('loading');
  const [message,setMessage]=useState('');
  const [selected,setSelected]=useState<string|null>(null);
  const [adding,setAdding]=useState(false);
  const [nudging,setNudging]=useState(false);
  const nudgeLock=useRef(false);
  const [nudgeTarget,setNudgeTarget]=useState<string|null>(null);
  const nudgeTargetRef=useRef<string|null>(null);
  const [previewIssues,setPreviewIssues]=useState<PdfIssue[]>([]);
  const fields = getPdfFields(template);
  const sizes=useRef<{width:number;height:number}[]>([]);
  useEffect(()=>{let alive=true;sizes.current=[];if(mode==='edit')void getPageSizes(template).then(p=>{if(alive)sizes.current=p}).catch(()=>{});return()=>{alive=false}},[mode,template.basePdf]);
  const dragName=useRef<string|null>(null),guideNode=useRef<HTMLDivElement|null>(null),dragTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  // Screen-space guides during a pointer drag. Snap is finalized using mm in the designer callback.
  useEffect(()=>{
    if(mode!=='edit'||!host.current)return;
    const el=host.current;let target:HTMLElement|null=null,startX=0,startY=0,raf=0;
    const clear=()=>{guideNode.current?.remove();guideNode.current=null;};
    const down=(e:PointerEvent)=>{const t=(e.target as Element)?.closest<HTMLElement>('.selectable[title]');if(!t||!el.contains(t)||e.button!==0||e.shiftKey||e.ctrlKey||e.metaKey)return;if(dragTimer.current)clearTimeout(dragTimer.current);dragName.current=null;target=t;startX=e.clientX;startY=e.clientY};
    const move=(e:PointerEvent)=>{if(!target||Math.hypot(e.clientX-startX,e.clientY-startY)<3)return;dragName.current=target.title;cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>{
      if(!target||!target.isConnected)return;const page=target.parentElement?.parentElement;if(!page)return;
      const r=target.getBoundingClientRect(),p=page.getBoundingClientRect();if(!r.width||!p.width)return;
      const moving={x:r.left,y:r.top,width:r.width,height:r.height};
      const others=Array.from(page.querySelectorAll<HTMLElement>('.selectable[title]')).filter(x=>x!==target).map(x=>{const a=x.getBoundingClientRect();return{x:a.left,y:a.top,width:a.width,height:a.height}});
      const a=nearestAlignment(moving,others,5);clear();if(a.gx===undefined&&a.gy===undefined)return;
      const layer=document.createElement('div');layer.className='hepi-smart-guides';layer.style.left=p.left+'px';layer.style.top=p.top+'px';layer.style.width=p.width+'px';layer.style.height=p.height+'px';
      if(a.gx!==undefined){const line=document.createElement('i');line.className='vertical';line.style.left=(a.gx-p.left)+'px';layer.append(line)}
      if(a.gy!==undefined){const line=document.createElement('i');line.className='horizontal';line.style.top=(a.gy-p.top)+'px';layer.append(line)}
      el.appendChild(layer);guideNode.current=layer;
    })};
    const up=()=>{target=null;cancelAnimationFrame(raf);clear();if(dragTimer.current)clearTimeout(dragTimer.current);dragTimer.current=setTimeout(()=>{dragName.current=null},120)};
    el.addEventListener('pointerdown',down,true);document.addEventListener('pointermove',move,true);document.addEventListener('pointerup',up,true);document.addEventListener('pointercancel',up,true);
    return()=>{el.removeEventListener('pointerdown',down,true);document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',up,true);document.removeEventListener('pointercancel',up,true);cancelAnimationFrame(raf);clear();if(dragTimer.current)clearTimeout(dragTimer.current);dragName.current=null};
  },[mode]);
  latestTemplate.current=template;
  latestInputs.current=inputs;
  callback.current=onChange;
  selectedCallback.current=onFieldSelect;

  // The field badges live in a DOM-only annotation layer; they are not PDF schemas.
  const refreshBadges = () => {
    const el=host.current;
    if (!el || mode !== 'edit') return;
    const lookup = new Map(getPdfFields(latestTemplate.current).map(f=>[f.id,String(f.number).padStart(2,'0')]));
    for (const target of el.querySelectorAll<HTMLElement>('.selectable[title]')) {
      const name=target.getAttribute('title') ?? '';
      const badge=lookup.get(name);
      if (badge) target.dataset.hepiNumber=badge;
      else delete target.dataset.hepiNumber;
    }
  };
  const refreshBadgesRef=useRef(refreshBadges);
  refreshBadgesRef.current=refreshBadges;

  useEffect(()=>{
    let cancelled=false, created:Instance|null=null, observer:MutationObserver|null=null;
    let selectionCallbackTimer: ReturnType<typeof setTimeout>|null=null;
    const mountPoint=host.current;
    setStatus('loading'); setMessage(''); setSelected(null); setNudgeTarget(null);nudgeTargetRef.current=null;
    if (!mountPoint) return;
    const child=document.createElement('div');
    child.style.width='100%'; child.style.height='100%'; child.style.position='relative';
    mountPoint.appendChild(child);
    void Promise.all([import('@pdfme/ui'),getPdfFont()]).then(([lib,font])=>{
      if(cancelled)return;
      const initial=latestTemplate.current;
      const editorWidth=mountPoint.getBoundingClientRect().width;
      const options:UIOptions={
        // pdfme maxZoom is a percentage (150 means 1.5×, not 1.5%).
        font,lang:'en',maxZoom:150,
        rightSidebarWidth:editorWidth<550?Math.max(180,Math.min(255,editorWidth-80)):310,
        sidebarOpen:editorWidth>=740,
        // Keep the editor readable with Hepiverse's accent, but PDF paper remains white.
        theme:{token:{colorPrimary:'#1976ed',borderRadius:8}},
        // Labels cover the commonly-used controls; pdfme defaults fill the remainder.
        labels:{
          'text':'Văn bản',
          'image':'Ảnh',
          'name':'Tên trường',
          'position':'Vị trí',
          'width':'Rộng',
          'height':'Cao',
          'page':'Trang', 'fieldsList':'Danh sách trường', 'fieldName':'Tên trường', 'field':'Trường', 'editField':'Chỉnh trường', 'type':'Loại', 'required':'Bắt buộc', 'editable':'Cho phép điền', 'rotate':'Góc xoay', 'opacity':'Độ đục', 'align':'Căn chỉnh', 'zoomIn':'Phóng to', 'zoomOut':'Thu nhỏ', 'cancel':'Hủy', 'close':'Đóng', 'clear':'Xóa', 'set':'Áp dụng', 'edit':'Chỉnh sửa', 'fitWidth':'Vừa chiều rộng', 'fitHeight':'Vừa chiều cao', 'schemas.fontSize':'Cỡ chữ', 'schemas.textColor':'Màu chữ', 'schemas.fontName':'Font chữ',
        },
      };
      const props={domContainer:child, template:normalizePdfTemplate(initial),options,plugins:pdfPlugins};
      if(mode==='edit'){
        const designer=new lib.Designer(props);
        designer.onChangeTemplate(raw=>{
          if(cancelled)return;
          let next=normalizePdfTemplate(raw);
          // Only a genuine single-field pointer translation snaps; exact numeric moves and resize remain untouched.
          const name=dragName.current;dragName.current=null;let snapped=false;let snapPage=0;
          if(name){const previous=latestTemplate.current;const pageIndex=next.schemas.findIndex(p=>p.some(f=>f.name===name));const row=next.schemas[pageIndex];const after=row?.find(f=>f.name===name),before=previous.schemas[pageIndex]?.find(f=>f.name===name);
           if(after&&before&&after.width===before.width&&after.height===before.height&&after.rotate===before.rotate&&(after.position.x!==before.position.x||after.position.y!==before.position.y)){
            const rect=(f:typeof after)=>({...f.position,width:f.width,height:f.height,rotate:f.rotate});
            const a=nearestAlignment(rect(after),row.filter(f=>f.name!==name&&!f.readOnly).map(rect),1.1);const size=sizes.current[pageIndex];if(!size||after.position.x+a.dx<0||after.position.x+a.dx+after.width>size.width+0.01)a.dx=0;if(!size||after.position.y+a.dy<0||after.position.y+a.dy+after.height>size.height+0.01)a.dy=0;
            if(a.dx||a.dy){next={...next,schemas:next.schemas.map((p,i)=>i===pageIndex?p.map(f=>f.name===name?{...f,position:{x:Math.max(0,after.position.x+a.dx),y:Math.max(0,after.position.y+a.dy)}}:f):p)};snapped=true;snapPage=pageIndex;}
           }
          }
          if(JSON.stringify(normalizePdfTemplate(latestTemplate.current).schemas)===JSON.stringify(next.schemas)){refreshBadgesRef.current();return;}
          emitted.current=next;
          applied.current=next;
          latestTemplate.current=next;
          callback.current(next);
          if(snapped)queueMicrotask(()=>{if(!cancelled&&instance.current===designer&&latestTemplate.current===next){try{designer.updateTemplate(normalizePdfTemplate(next),{page:snapPage})}catch(e){setMessage(describeError(e))}}});
          refreshBadgesRef.current();
        });
        designer.onChangeSelection(selection=>{
          if(cancelled)return;
          const name=selection.schemas[0]?.name??null;
          setSelected(name);
          if(name){nudgeTargetRef.current=name;setNudgeTarget(name)}
          selectedCallback.current?.(name);
        });
        observer=new MutationObserver(()=>refreshBadgesRef.current());
        observer.observe(child,{childList:true,subtree:true,attributes:true,attributeFilter:['title']});
        selectionCallbackTimer=setTimeout(()=>refreshBadgesRef.current(),0);
        created=designer;
      }else{
        created=new lib.Viewer({...props,inputs:[stableInput(initial,latestInputs.current)]});
      }
      instance.current=created;
      applied.current=initial;
      setStatus('ready');
    }).catch(error=>{
      if(!cancelled){setStatus('error');setMessage(describeError(error));}
    });
    return ()=>{
      cancelled=true;
      observer?.disconnect();
      if(selectionCallbackTimer!==null)clearTimeout(selectionCallbackTimer);
      if(instance.current===created)instance.current=null;
      applied.current=null;
      emitted.current=null;
      // Nested React roots may complain if synchronously unmounted during parent's commit.
      const old=created;
      if(old)queueMicrotask(()=>{try{old.destroy();}catch{}finally{child.remove();}});
      else child.remove();
    };
  },[mode]);

  useEffect(()=>{
    const current=instance.current;
    if(!current||status!=='ready')return;
    if(template===emitted.current||template===applied.current){refreshBadgesRef.current();return;}
    try{
      current.updateTemplate(normalizePdfTemplate(template));
      applied.current=template;
      if(isViewer(current))current.setInputs([stableInput(template,latestInputs.current)]);
      refreshBadgesRef.current();
    }catch(error){setStatus('error');setMessage(describeError(error));}
  },[template,status]);

  useEffect(()=>{
    const current=instance.current;
    if(status==='ready'&&current&&isViewer(current)){
      try{current.setInputs([stableInput(template,inputs)]);}
      catch(error){setStatus('error');setMessage(describeError(error));}
    }
  },[inputs,template,status]);

  useEffect(()=>{
    let active=true;
    if(mode!=='preview'||!showValidation){setPreviewIssues([]);return;}
    // Do not block navigating away; stale async validations are ignored.
    void validatePdfInputs(template,inputs??emptyValues).then(issues=>{
      if(active)setPreviewIssues(issues);
    }).catch(error=>{if(active)setPreviewIssues([{severity:'error',code:'preview',message:describeError(error)}]);});
    return ()=>{active=false;};
  },[mode,template,inputs,showValidation]);

  async function insertField(type:'text'|'image'|'qrcode') {
    const current=instance.current;
    if(!current||!isDesigner(current)||adding)return;
    setAdding(true);
    try{
      const page=current.getPageCursor();
      const snapshot=latestTemplate.current;
      const next=await addPdfField(snapshot,type,page);
      // Do not overwrite a concurrent drag or external template update.
      if(instance.current!==current||latestTemplate.current!==snapshot)return;
      current.updateTemplate(normalizePdfTemplate(next),{page});
    }catch(error){setMessage(describeError(error));}
    finally{setAdding(false);}
  }

  function focusField(fieldId:string,page:number) {
    const current=instance.current;
    if(!current||!isDesigner(current))return;
    try {
      current.selectSchemas({name:fieldId,pageIndex:page-1},{scroll:true});
      setSelected(fieldId);
      nudgeTargetRef.current=fieldId;setNudgeTarget(fieldId);
      selectedCallback.current?.(fieldId);
    } catch(error) {
      setMessage(describeError(error));
    }
  }

  async function moveSelected(dx:number,dy:number){
    const current=instance.current,fieldId=nudgeTargetRef.current,snapshot=latestTemplate.current;
    if(!current||!isDesigner(current)||!fieldId||adding||nudgeLock.current)return;
    nudgeLock.current=true;setNudging(true);setMessage('');
    try{
      const field=getPdfFields(snapshot).find(f=>f.id===fieldId);
      if(!field)return;
      const next=await nudgePdfField(snapshot,fieldId,dx,dy);
      if(instance.current!==current||latestTemplate.current!==snapshot||nudgeTargetRef.current!==fieldId||next===snapshot)return;
      current.updateTemplate(normalizePdfTemplate(next),{page:field.page-1});
      // The chosen mobile target persists across PDFME clearing transient canvas selection.
      // Do not auto-select or overwrite a more recent user field choice.
    }catch(error){setMessage(describeError(error))}
    finally{nudgeLock.current=false;setNudging(false)}
  }

  const nudgeField=fields.find(f=>f.id===nudgeTarget);
  return <section className={['hepi-pdf-editor',className].filter(Boolean).join(' ')} aria-label={mode==='edit'?'Thiết kế mẫu PDF':'Xem trước PDF'}>
    {mode==='edit' && <div className="hepi-pdf-editor-tools">
      <div className="hepi-pdf-h"> 
        <details className="help"><summary aria-label="Hướng dẫn đặt trường">ⓘ</summary><div>Kéo trường gần mép hoặc tâm của trường khác để hiện đường dóng. Kéo nhẹ để căn; chỉnh X/Y vẫn dùng được.</div></details>
        <div className="hepi-pdf-adds">
          <button type="button" disabled={status!=='ready'||adding} onClick={()=>void insertField('text')}>+ Văn bản</button>
          <button type="button" disabled={status!=='ready'||adding} onClick={()=>void insertField('image')}>+ Ảnh</button>
          <button type="button" disabled={status!=='ready'||adding} onClick={()=>void insertField('qrcode')}>+ QR</button>
        </div>
      </div>
      <div className="hepi-pdf-field-strip" aria-label="Các vị trí đã đánh dấu">
        {fields.length?fields.map(field=><button key={field.id+'-'+field.number} type="button"
          className={'hepi-pdf-field-btn'+(selected===field.id?' selected':'')+(nudgeTarget===field.id?' nudge-target':'')} aria-pressed={selected===field.id}
          title={field.label+' · Trang '+field.page} onClick={()=>focusField(field.id,field.page)}>
          <span>{String(field.number).padStart(2,'0')}</span><span>{field.label}</span><small>T{field.page}</small>
        </button>):<span className="hepi-pdf-empty">Chưa có vùng điền</span>}
      </div>
      <div className="hepi-pdf-nudge" aria-label="Dịch chuyển trường">
        <span>{nudgeField?'Trường '+String(nudgeField.number).padStart(2,'0')+' · 2 mm':'Chọn trường để dịch'}</span>
        {[[-2,0,'←','Dịch trái'],[0,-2,'↑','Dịch lên'],[0,2,'↓','Dịch xuống'],[2,0,'→','Dịch phải']].map(([dx,dy,arrow,label])=><button key={label} type="button" aria-label={String(label)} disabled={!nudgeField||status!=='ready'||adding||nudging} onClick={()=>void moveSelected(Number(dx),Number(dy))}>{arrow}</button>)}
      </div>
    </div>}
    {mode==='preview'&&previewIssues.length>0&&<div className="hepi-pdf-issues" role="status">
      <b>{previewIssues.some(x=>x.severity==='error')?'Có lỗi cần xử lý trước khi xuất':'Lưu ý'}</b>
      <ul>{previewIssues.slice(0,8).map((x,i)=><li key={x.code+'-'+i}>{x.fieldId?x.fieldId+': ':''}{x.message}</li>)}</ul>
      {previewIssues.length>8&&<small>Và {previewIssues.length-8} vấn đề khác.</small>}
    </div>}
    {message&&<div role="alert" className="hepi-pdf-error">{message}</div>}
    <div className="hepi-pdf-viewport" style={{height} as CSSProperties}>
      <div ref={host} className={'hepi-pdf-host '+(mode==='edit'?'is-edit':'is-preview')}/>
      {status==='loading'&&<div className="hepi-pdf-overlay" role="status">Đang nạp trình thiết kế…</div>}
      {status==='error'&&<div className="hepi-pdf-overlay" role="alert">Không thể mở PDF. Kiểm tra lại mẫu.</div>}
    </div>
  </section>;
}
