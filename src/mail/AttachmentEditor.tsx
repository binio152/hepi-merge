import {DESKTOP_BATCH_BYTES,PROVIDER_WARNING_RAW_BYTES,deviceBatchBudget} from '../limits';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Paperclip,Trash2,Users} from 'lucide-react';
import type {DataRow,Attachment} from '../contracts';
import {normalizeLocalAttachment,SUPPORTED_LOCAL_ATTACHMENT_EXTENSIONS,type AttachmentRule} from './attachment-rules';
import {MAX_EML_ATTACHMENT_BYTES,validateEmlFilename} from './index';

const fmt=(bytes:number)=> (bytes/1024/1024).toFixed(2)+' MiB';
const maxSource=DESKTOP_BATCH_BYTES;
const maxAttachmentRules=128;
const maxEmlAttachments=64;
const nameKey=(value:string)=>value.normalize('NFKC').toLowerCase();
const encoder=new TextEncoder();

export function activeAttachmentRules(rules:readonly AttachmentRule[],rows:readonly DataRow[]):AttachmentRule[]{
 const idset=new Set(rows.map(r=>r.id));
 return rules.flatMap(rule=>rule.scope==='all'?[rule]:rule.rowIds?.some(id=>idset.has(id))?[{...rule,rowIds:rule.rowIds.filter(id=>idset.has(id))}]:[]);
}

type CandidateFile={name:string;size:number};
type Totals={count:number;bytes:number;names:Set<string>};
const emptyTotals=():Totals=>({count:0,bytes:0,names:new Set()});
function addTotals(totals:Totals,files:readonly Attachment[]){
 for(const f of files){totals.count++;totals.bytes+=f.bytes.byteLength;totals.names.add(nameKey(f.filename));}
}
/** Check metadata before reading potentially large local file buffers; reserve one generated document per EML. */
export function preflightAttachmentCandidate(
 rules:readonly AttachmentRule[],rows:readonly DataRow[],scope:'all'|'selected',rowIds:readonly string[],files:readonly CandidateFile[],sourceCap=maxSource,generatedCount=1,
):string[]{
 if(rules.length>=maxAttachmentRules)throw new Error('Tối đa 128 nhóm đính kèm.');
 if(!Number.isInteger(generatedCount)||generatedCount<1||generatedCount>=maxEmlAttachments)throw Error('Số tài liệu không hợp lệ.');
 if(!files.length||files.length+generatedCount>maxEmlAttachments)throw new Error('Tối đa '+(maxEmlAttachments-generatedCount)+' tệp bổ sung mỗi thư để dành chỗ cho tài liệu tạo mới.');
 const roster=new Set(rows.map(row=>row.id));
 const ids=scope==='all'?[...roster]:[...rowIds];
 if(!ids.length)throw new Error('Chọn ít nhất một hồ sơ.');
 if(ids.some(id=>!roster.has(id))||new Set(ids).size!==ids.length)throw new Error('Danh sách hồ sơ đã thay đổi; hãy chọn lại.');
 const totalSource=rules.reduce((sum,r)=>sum+r.files.reduce((n,f)=>n+f.bytes.byteLength,0),0);
 const names=new Set<string>();
 let candidateBytes=0;
 for(const file of files){
  validateEmlFilename(file.name);
  if(!file.name.includes('.')||!SUPPORTED_LOCAL_ATTACHMENT_EXTENSIONS.includes(file.name.split('.').pop()!.toLowerCase()))throw new Error(`Định dạng tệp "${file.name}" chưa hỗ trợ.`);
  if(!Number.isSafeInteger(file.size)||file.size<=0)throw new Error(`Tệp "${file.name}" không có dữ liệu.`);
  if(file.size>=MAX_EML_ATTACHMENT_BYTES)throw new Error('Một tệp chiếm hết giới hạn 32 MiB; cần chừa chỗ cho tài liệu tạo mới.');
  const key=nameKey(file.name);
  if(names.has(key))throw new Error(`Tên tệp "${file.name}" bị trùng trong nhóm.`);
  names.add(key);candidateBytes+=file.size;
 }
 if(totalSource+candidateBytes>sourceCap)throw new Error(`Tổng các tệp nguồn vượt ${Math.floor(sourceCap/1024/1024)} MiB trên thiết bị này.`);
 const targets=new Set(ids);
 const common=emptyTotals(),specific=new Map<string,Totals>();
 for(const rule of rules){
  if(rule.scope==='all')addTotals(common,rule.files);
  else for(const id of rule.rowIds||[])if(targets.has(id)){
   const totals=specific.get(id)||emptyTotals();addTotals(totals,rule.files);specific.set(id,totals);
  }
 }
 for(const id of ids){
  const group=specific.get(id);
  for(const key of names)if(common.names.has(key)||group?.names.has(key))throw new Error(`${id}: tên tệp đã có trong nhóm khác.`);
  if(common.count+(group?.count||0)+files.length+generatedCount>maxEmlAttachments)throw new Error(`${id}: tổng số tệp vượt 64 (đã tính tài liệu tạo mới).`);
  if(common.bytes+(group?.bytes||0)+candidateBytes+generatedCount>MAX_EML_ATTACHMENT_BYTES)throw new Error(`${id}: tổng tệp vượt 32 MiB (cần chừa chỗ cho tài liệu tạo mới).`);
 }
 return ids;
}

function approximateMimeBytes(file:Attachment){
 const base64=4*Math.ceil(file.bytes.byteLength/3);
 return base64+2*Math.max(0,Math.ceil(base64/76)-1)+8*encoder.encode(file.filename).length+512;
}

export function AttachmentEditor({rows,rules,onChange,disabled=false,onLoadingChange,sourceCap=deviceBatchBudget(),generatedCount=1}:{sourceCap?:number;generatedCount?:number;rows:readonly DataRow[];rules:AttachmentRule[];onChange:(rules:AttachmentRule[])=>void;disabled?:boolean;onLoadingChange?:(loading:boolean)=>void}){
 const [group,setGroup]=useState(false),[filter,setFilter]=useState(''),[ids,setIds]=useState<Set<string>>(new Set()),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const inFlight=useRef(false),alive=useRef(false),ticket=useRef(0);
 const latest=useRef({rows,rules,onChange,onLoadingChange,disabled});
 latest.current={rows,rules,onChange,onLoadingChange,disabled};
 useEffect(()=>{
  alive.current=true;
  return()=>{
   alive.current=false;ticket.current++;
   if(inFlight.current){inFlight.current=false;latest.current.onLoadingChange?.(false);}
  };
 },[]);
 const filtered=useMemo(()=>rows.filter(r=>!filter||[r.id,...Object.values(r.values)].some(v=>v.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))),[rows,filter]);
 const rowSet=useMemo(()=>new Set(rows.map(r=>r.id)),[rows]);
 useEffect(()=>setIds(prev=>new Set([...prev].filter(id=>rowSet.has(id)))),[rowSet]);
 const effective=useMemo(()=>activeAttachmentRules(rules,rows),[rules,rows]);
 const selectedCount=[...ids].filter(id=>rowSet.has(id)).length;
 const totalSource=rules.reduce((sum,r)=>sum+r.files.reduce((n,f)=>n+f.bytes.byteLength,0),0);
 const estimate=effective.reduce((sum,r)=>sum+r.files.reduce((n,f)=>n+approximateMimeBytes(f),0)*(r.scope==='all'?rows.length:r.rowIds?.length||0),0);
 const perRowMax=useMemo(()=>{let common=0;const groupBytes=new Map<string,number>();for(const r of effective){const n=r.files.reduce((sum,f)=>sum+f.bytes.byteLength,0);if(r.scope==='all')common+=n;else for(const id of r.rowIds||[])groupBytes.set(id,(groupBytes.get(id)||0)+n)}return common+Math.max(0,...groupBytes.values())},[effective]);
 async function add(files:File[],scope:'all'|'selected'){
  if(latest.current.disabled||inFlight.current||!alive.current||!files.length)return;
  inFlight.current=true;const currentTicket=++ticket.current;
  const launch=latest.current;
  setError('');setLoading(true);launch.onLoadingChange?.(true);
  const isCurrent=()=>alive.current&&ticket.current===currentTicket;
  const validateCurrent=()=>{
   if(!isCurrent())throw new Error('Đã hủy đọc tệp.');
   if(latest.current.rows!==launch.rows||latest.current.rules!==launch.rules)throw new Error('Danh sách hoặc nhóm tệp đã thay đổi; hãy chọn lại tệp.');
  };
  try{
   const cap=sourceCap;
   const targetIds=preflightAttachmentCandidate(launch.rules,launch.rows,scope,[...ids].filter(id=>rowSet.has(id)),files,cap,generatedCount);
   const attachments:Attachment[]=[];
   for(const f of files){
    validateCurrent();
    const bytes=new Uint8Array(await f.arrayBuffer());
    validateCurrent();
    attachments.push(normalizeLocalAttachment(f.name,bytes,f.type));
   }
   validateCurrent();
   const rule:AttachmentRule={id:crypto.randomUUID(),scope,files:attachments,...(scope==='selected'?{rowIds:targetIds}:{})};
   latest.current.onChange([...launch.rules,rule]);
   if(scope==='selected'){setIds(new Set());setGroup(false);setFilter('');}
  }catch(e){if(isCurrent())setError(e instanceof Error?e.message:String(e));}
  finally{
   if(isCurrent()){inFlight.current=false;setLoading(false);latest.current.onLoadingChange?.(false);}
  }
 }
 const accept=SUPPORTED_LOCAL_ATTACHMENT_EXTENSIONS.map(x=>'.'+x).join(',');
 return <div className="stack-sm">
  <div className="row between"><strong style={{fontSize:13}}>Đính kèm thêm</strong><span className="tag">{rules.length} nhóm</span></div>
  {rules.map(rule=>{const count=rule.rowIds?.filter(id=>rowSet.has(id)).length||0;return <div className="result-row" key={rule.id}><div><div className="result-name">{rule.scope==='all'?'Chung cho tất cả':count?count+' hồ sơ đã chọn':'Không áp dụng đợt này'}</div><div className="muted">{rule.files.map(f=>f.filename).join(', ')}</div></div><button type="button" className="icon-button" disabled={disabled||loading} aria-label="Bỏ nhóm tệp" onClick={()=>onChange(rules.filter(r=>r.id!==rule.id))}><Trash2 size={15}/></button></div>})}
  <label className="btn" style={{cursor:'pointer'}}><Paperclip size={16}/> Thêm tệp chung<input hidden type="file" accept={accept} multiple disabled={disabled||loading} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void add(files,'all')}}/></label>
  <button className="btn" type="button" disabled={disabled||loading} onClick={()=>setGroup(v=>!v)}><Users size={16}/> Thêm theo nhóm</button>
  {group&&<div className="stack-sm"><label className="field">Lọc hồ sơ<input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Tên, mã, đơn vị..." disabled={disabled||loading}/></label><div className="row between"><button className="btn" type="button" disabled={disabled||loading} onClick={()=>setIds(prev=>new Set([...prev,...filtered.map(r=>r.id)]))}>Thêm kết quả lọc</button><span className="tag good">{selectedCount} đã chọn</span><button className="btn" type="button" disabled={disabled||loading||!selectedCount} onClick={()=>setIds(new Set())}>Bỏ chọn</button></div>
   <div className="group-rows">{filtered.slice(0,100).map(r=><label className="row" key={r.id}><input type="checkbox" disabled={disabled||loading} checked={ids.has(r.id)} onChange={()=>setIds(prev=>{const n=new Set(prev);n.has(r.id)?n.delete(r.id):n.add(r.id);return n})}/><span>{r.id} · {Object.values(r.values)[0]}</span></label>)}{filtered.length>100&&<span className="muted">Hiện 100 dòng; nút chọn áp dụng toàn bộ kết quả lọc.</span>}</div>
   <label className={'btn'+(!selectedCount?' disabled-label':'')}><Paperclip size={16}/> Chọn tệp cho {selectedCount} hồ sơ<input hidden type="file" accept={accept} multiple disabled={disabled||loading||!selectedCount} onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void add(files,'selected')}}/></label></div>}
  <small className="muted">Tối đa 64 tệp và 32 MiB gốc mỗi EML (gồm tài liệu tạo ra). Từ khoảng 18 MiB nên chia thư: dịch vụ gửi có thể giới hạn thấp hơn.</small>
  {!!rules.length&&<div className={'callout'+(perRowMax>=MAX_EML_ATTACHMENT_BYTES?' error':'')}><span>Nguồn lưu một bản: {fmt(totalSource)}.</span><br/>EML tăng thêm khoảng {fmt(estimate)} cho đợt này (chưa tính tài liệu tạo mới).{perRowMax>=MAX_EML_ATTACHMENT_BYTES?' Một thư vượt giới hạn đính kèm.':perRowMax>=PROVIDER_WARNING_RAW_BYTES?' Lưu ý: thư có thể vượt giới hạn nhà cung cấp.':''}</div>}
  {error&&<div className="callout error" role="alert">{error}</div>}{loading&&<span className="muted">Đang đọc tệp...</span>}
 </div>
}
