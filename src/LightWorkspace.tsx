import {deviceBatchBudget,DESKTOP_BATCH_BYTES,stagePayloadBudget,shrinkStageSize} from './limits';
import {useEffect,useRef,useState} from 'react';
import {matchingName} from './saved-library';
import {recoveryAdvice} from './recovery-advice';
import {Download,Trash2,Play,Square,ShieldCheck,ArrowLeft} from 'lucide-react';
import {listLightJobs,runNextPart,readLightPart,deleteLightJob,setLightStageSize,LIGHT_MAX_PART_BYTES,type LightJobInfo,type LightSnapshot} from './light-job';
import {runPdfJobInWorker} from './job-client';
import {runDocxJob} from './docx/job';
import type {PdfEmailOptions} from './job';
import type {PdfTemplate} from './pdf';
import type {DocxField,DocxTemplate} from './docx';
import type {FieldBinding,DataRow} from './contracts';
import {activeAttachmentRules} from './mail/AttachmentEditor';
import type {MultiConfig} from './multi-job';
import {runMultiJobInWorker} from './multi-job-client';

export type LightConfig={kind:'multi';multi:MultiConfig;folders:Record<string,string>}|{
 kind:'pdf'|'docx';template?:PdfTemplate;
 docx?:{sourceBytes:Uint8Array;template:DocxTemplate;fields:DocxField[]};
 bindings:FieldBinding[];filenameColumn?:string;email?:PdfEmailOptions;
};
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
const mb=(n:number)=> (n/1024/1024).toFixed(2)+' MB';
const stateLabel=(s:string)=>({ready:'Sẵn sàng',running:'Đang xử lý',paused:'Đã tạm dừng',error:'Cần xử lý lỗi',complete:'Hoàn thành'}[s]||s);
function downloadBlob(blob:Blob,filename:string){const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=filename;document.body.appendChild(a);a.click();a.remove();return u}
async function processStage(snapshot:LightSnapshot<LightConfig>,rows:DataRow[],signal?:AbortSignal,maxOutputBytes=stagePayloadBudget(deviceBatchBudget(),rows.length)){
 const c=snapshot.config;
 if(c.kind==='multi')return runMultiJobInWorker({data:snapshot.data,config:c.multi,stageRows:rows,allocatedFolders:c.folders,signal,maxSourceBytes:deviceBatchBudget(),maxOutputBytes});
 // A selected-group attachment is bound to immutable row IDs; stage receives only its own IDs.
 const email=c.email?{...c.email,attachmentRules:activeAttachmentRules(c.email.attachmentRules||[],rows)}:undefined;
 const shared={data:{...snapshot.data,rows},bindings:c.bindings,filenameColumn:c.filenameColumn,email,signal,maxSourceBytes:deviceBatchBudget(),maxOutputBytes};
 if(c.kind==='docx'&&c.docx)return runDocxJob({...shared,...c.docx});
 if(c.kind==='pdf'&&c.template)return runPdfJobInWorker({...shared,template:c.template});
 throw new Error('Không đọc được mẫu đã lưu trong đợt xử lý.');
}

export function LightWorkspace({initialJobId,autoStart,onBack,onBusyChange}:{initialJobId?:string;autoStart?:boolean;onBack:()=>void;onBusyChange:(v:boolean)=>void}){
 const [jobs,setJobs]=useState<LightJobInfo[]>([]),[selected,setSelected]=useState(initialJobId||''),[current,setCurrent]=useState<LightJobInfo|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState(''),[size,setSize]=useState(5),[search,setSearch]=useState(''),[stateFilter,setStateFilter]=useState('all');
 const advice=current?recoveryAdvice(current):undefined;
 const matches=jobs.filter(j=>matchingName(j.label,search)&&(stateFilter==='all'||(stateFilter==='pending'?j.state!=='complete':j.state==='complete')));
 const abortRef=useRef<AbortController|null>(null),operation=useRef<symbol|null>(null),autoStarted=useRef(false),mounted=useRef(false);
 const [processing,setProcessing]=useState(false);
 const downloadRef=useRef<{url:string;timer:ReturnType<typeof setTimeout>}|null>(null);
 function releaseDownload(){if(downloadRef.current){clearTimeout(downloadRef.current.timer);URL.revokeObjectURL(downloadRef.current.url);downloadRef.current=null}}
 async function refresh(id=selected){const list=await listLightJobs();const job=list.find(j=>j.id===id)||list[0];if(mounted.current){setJobs(list);setCurrent(job||null);setSelected(job?.id||'');if(job)setSize(job.stageSize)}return job}
 // Acquire synchronously before yielding. Every operation, including one ZIP read, owns
 // the workspace until completion; no stale selection, competing writes or multi-part RAM spikes.
 async function locked(work:()=>Promise<void>){if(operation.current)return;const token=Symbol();operation.current=token;setBusy(true);onBusyChange(true);setError('');setNote('');try{await work()}catch(e){if(mounted.current)setError(errorText(e))}finally{if(operation.current===token){operation.current=null;if(mounted.current){setBusy(false);onBusyChange(false)}}}}
 useEffect(()=>{mounted.current=true;const timer=setTimeout(()=>{if(autoStart&&initialJobId&&!autoStarted.current){autoStarted.current=true;void run(initialJobId)}else void locked(async()=>{await refresh(initialJobId)})},0);return()=>{clearTimeout(timer);mounted.current=false;abortRef.current?.abort();releaseDownload()}},[]);
 function run(id:string){return locked(async()=>{setProcessing(true);releaseDownload();const controller=new AbortController();abortRef.current=controller;
  try{let job=await refresh(id);if(!job||job.id!==id)throw new Error('Không tìm thấy đợt xử lý đã lưu.');
   while(job.cursor<job.total&&!controller.signal.aborted){const cursor=job.cursor;job=await runNextPart<LightConfig>(id,processStage,controller.signal,deviceBatchBudget()===DESKTOP_BATCH_BYTES);if(mounted.current){setCurrent(job);setJobs(prev=>prev.map(j=>j.id===id?job!:j))}if(job.state==='error'&&job.failureCode==='part-budget'&&!controller.signal.aborted){const smaller=shrinkStageSize(job.stageSize);if(smaller!==null){job=await setLightStageSize(id,smaller);if(mounted.current){setCurrent(job);setSize(smaller);setNote('Đã giảm phần tiếp theo còn '+smaller+' hồ sơ để không vượt bộ nhớ.')}continue}}if(job.state==='error'||job.state==='paused'||job.cursor<=cursor)break;await new Promise(resolve=>setTimeout(resolve,0))}
   await refresh(id);
   if(mounted.current){setNote(job.state==='complete'?'Đã lưu các phần đầu ra. Tải từng ZIP riêng.':job.message||'Đã giữ các phần hoàn tất. Có thể tiếp tục sau.');if(job.state==='error')setError(job.message||'Không thể tạo phần tiếp theo.')}
  }catch(e){try{await refresh(id)}catch{}throw e}
  finally{abortRef.current=null;if(mounted.current)setProcessing(false)}
 })}
 function getPart(index:number,name:string){const id=current?.id;if(!id)return;return locked(async()=>{releaseDownload();const blob=await readLightPart(id,index);if(!mounted.current)return;const downloadName=name.replace(/^Hepi-Batch-/, 'Hepi-Merge-');const url=downloadBlob(blob,downloadName);downloadRef.current={url,timer:setTimeout(()=>{if(downloadRef.current?.url===url)releaseDownload()},30000)};setNote('Đã xác minh và chuẩn bị tải '+downloadName)})}
 function applySize(){const id=current?.id;if(!id)return;return locked(async()=>{await setLightStageSize(id,size);await refresh(id);if(mounted.current)setNote('Kích thước áp dụng từ phần tiếp theo.')})}
 function remove(){const id=current?.id;if(!id||operation.current||!confirm('Xóa đợt này, dữ liệu và '+current.parts.length+' phần đã lưu trên thiết bị? Hãy tải ZIP cần giữ trước khi xóa.'))return;return locked(async()=>{releaseDownload();await deleteLightJob(id);await refresh('');if(mounted.current)setNote('Đã xóa đợt lưu cục bộ.')})}
 return <div className="stack">
 {error&&<div className="callout error" role="alert">{error}</div>}{note&&<div className="callout good" role="status">{note}</div>}
 <div className="workspace">
 <section className="panel"><div className="panel-head"><h2>Đợt lưu cục bộ</h2><ShieldCheck size={20}/></div><div className="panel-body stack">
 <div className="saved-filters"><label className="field">Tìm đợt<input type="search" disabled={busy} value={search} onChange={e=>setSearch(e.target.value)}/></label><label className="field">Trạng thái<select disabled={busy} value={stateFilter} onChange={e=>setStateFilter(e.target.value)}><option value="all">Tất cả</option><option value="pending">Chưa xong</option><option value="complete">Hoàn thành</option></select></label></div><label className="field">Chọn đợt xử lý<select value={selected} disabled={busy} onChange={e=>{const id=e.target.value;void locked(async()=>{await refresh(id)})}}><option value="">Chưa có đợt</option>{current&&!matches.some(j=>j.id===current.id)&&<option value={current.id}>{current.label} (đang xem, ngoài bộ lọc)</option>}{matches.map(j=><option key={j.id} value={j.id}>{j.label} · {stateLabel(j.state)} · {j.cursor}/{j.total}</option>)}</select></label>
 {current&&<><div className="muted">Cập nhật {new Date(current.updatedAt).toLocaleString('vi-VN')}{current.message&&<span className="wrap"> · {current.message}</span>}</div><div className="callout">{stateLabel(current.state)} · {current.cursor}/{current.total} hồ sơ</div><progress max={current.total||1} value={current.cursor}/>{advice&&<div className="callout"><strong>{advice.title}</strong><p>{advice.detail}</p>{advice.suggestedSize!==undefined&&<button className="btn" disabled={busy} onClick={()=>setSize(advice.suggestedSize!)}>Chọn {advice.suggestedSize} hồ sơ/phần</button>}</div>}{current.cursor<current.total&&<><label className="field">Số hồ sơ mỗi phần<select disabled={busy||current.cursor===current.total} value={size} onChange={e=>setSize(Number(e.target.value))}>{Array.from({length:current.maxStageSize??10},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></label><button className="btn" disabled={busy||advice?.blockRetry||size===current.stageSize||current.cursor===current.total} onClick={()=>void applySize()}>Áp dụng từ phần tiếp theo</button><button className="btn primary full" disabled={busy||advice?.blockRetry||size!==current.stageSize||current.cursor===current.total} onClick={()=>void run(current.id)}><Play size={17}/> {current.cursor?'Tiếp tục':'Bắt đầu'}</button></>}{processing&&<button className="btn" onClick={()=>abortRef.current?.abort()}><Square size={15}/> Dừng an toàn</button>}<button className="btn danger" disabled={busy} onClick={()=>void remove()}><Trash2 size={17}/> Xóa đợt lưu</button></>}
 <div className="muted">Lưu mẫu và dữ liệu của đợt này trên thiết bị; xóa khi không cần. Không tải lên máy chủ.</div><button className="btn" disabled={busy} onClick={onBack}><ArrowLeft size={17}/> Về dự án</button></div></section>
 <section className="panel"><div className="panel-head"><h2>Kết quả từng phần</h2>{current&&<span className="tag">{current.parts.length} phần</span>}</div><div className="panel-body stack">{!current?<div className="empty"><strong>Chưa có đợt lưu</strong><span>Chọn Chế độ nhẹ tại bước kiểm tra.</span></div>:<><div className="stats"><div><strong>{current.succeeded}</strong><span>Thành công</span></div><div><strong>{current.failed}</strong><span>Lỗi</span></div><div><strong>{current.total-current.cursor}</strong><span>Chưa xử lý</span></div></div>{current.parts.map(part=><div className="result-row" key={part.index}><div><div className="result-name">Phần {part.index} · {part.total} hồ sơ</div><span className="muted">{part.succeeded} thành công · {part.failed} lỗi · {mb(part.bytes)}{part.failed>0?' · xem report.csv':''}</span></div><button className="btn" disabled={busy} onClick={()=>void getPart(part.index,part.filename)}><Download size={17}/> ZIP</button></div>)}{!current.parts.length&&<div className="empty"><strong>Chưa có phần nào</strong><span>Kết quả được lưu sau từng phần đã xác minh.</span></div>}<div className="callout">Tải và giải nén từng ZIP vào thư mục riêng. Không cần tải tất cả phần vào RAM cùng lúc. Mỗi hồ sơ giữ nguyên bộ tài liệu; phần 1 hồ sơ trên PC có thể dùng tối đa 64 MiB dữ liệu đầu ra.</div></>}</div></section>
 </div></div>
}
