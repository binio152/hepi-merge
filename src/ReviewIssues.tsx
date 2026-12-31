import {useMemo,useState} from 'react';
import {Eye,ChevronLeft,ChevronRight,AlertCircle,Download} from 'lucide-react';
import type {DataRow} from './contracts';
import {downloadLocalCsv} from './ExportFailures';
import {reviewIssuesCsv} from './result-recovery';
import {filterReviewIssues,type ReviewIssue,type ReviewScope} from './review-model';

const PAGE=25;
export function ReviewIssues({issues,rows,onSelect,selectedId,disabled=false,checked=false}:{issues:readonly ReviewIssue[];rows:readonly DataRow[];onSelect:(id:string)=>void;selectedId?:string;disabled?:boolean;checked?:boolean}){
 const [scope,setScope]=useState<ReviewScope>('all'),[query,setQuery]=useState(''),[page,setPage]=useState(0);
 const rowMap=useMemo(()=>new Map(rows.map(row=>[row.id,row])),[rows]);
 const errors=issues.filter(i=>i.severity==='error').length;
 const filtered=useMemo(()=>filterReviewIssues(issues,scope,query,rowMap),[issues,scope,query,rowMap]);
 const pages=Math.max(1,Math.ceil(filtered.length/PAGE)),safePage=Math.min(page,pages-1);
 if(!issues.length)return checked?<div className="callout good">Không phát hiện lỗi hoặc cảnh báo trong lần kiểm tra.</div>:null;
 return <section className="review-issues" aria-label="Danh sách lỗi và cảnh báo">
  <div className="row between"><strong>Điểm cần xem lại</strong><span className="muted">{issues.length} mục</span></div><div className="row"><button type="button" className="btn" disabled={disabled} onClick={()=>downloadLocalCsv(reviewIssuesCsv(issues),'Bao-cao-kiem-tra.csv')}><Download size={15}/> CSV kiểm tra ({issues.length})</button></div>
  <div className="review-filters" aria-label="Lọc điểm cần xem lại">
   {([{id:'all',name:'Tất cả',count:issues.length},{id:'error',name:'Lỗi',count:errors},{id:'warning',name:'Cảnh báo',count:issues.length-errors}] as const).map(s=><button className={'btn'+(scope===s.id?' active':'')} type="button" key={s.id} aria-pressed={scope===s.id} onClick={()=>{setScope(s.id);setPage(0)}}>{s.name} <b>{s.count}</b></button>)}
  </div>
  <label className="field"><input type="search" aria-label="Tìm điểm cần xem lại" placeholder="Tìm tên, mã hoặc nội dung lỗi" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}}/></label>
  {!filtered.length?<p className="muted">Không có mục khớp bộ lọc.</p>:<div className="review-issue-list">
   {filtered.slice(safePage*PAGE,(safePage+1)*PAGE).map((i,index)=>{
    const row=i.rowId?rowMap.get(i.rowId):undefined;
    return <div className={'review-issue '+i.severity+(row?.id===selectedId?' current':'')} key={safePage*PAGE+index}>
      <div className="review-issue-text"><div className="row"><span className={'review-status '+i.severity}>{i.severity==='error'?'Lỗi':'Cảnh báo'}</span><span className="muted">{i.rowId||'Cấu hình / mẫu'}</span></div><div>{i.message}</div>{i.fieldId&&<small>Trường: {i.fieldId}</small>}</div>
      {row&&<button type="button" className="btn review-open" aria-label={'Xem hồ sơ '+row.id} disabled={disabled} onClick={()=>onSelect(row.id)}><Eye size={16}/> Xem</button>}
    </div>
   })}
  </div>}
  {pages>1&&<div className="row between"><button className="icon-button" type="button" aria-label="Trang lỗi trước" disabled={safePage===0} onClick={()=>setPage(safePage-1)}><ChevronLeft size={16}/></button><span className="muted">{safePage+1}/{pages} · {filtered.length} mục</span><button className="icon-button" type="button" aria-label="Trang lỗi sau" disabled={safePage===pages-1} onClick={()=>setPage(safePage+1)}><ChevronRight size={16}/></button></div>}
  <p className="muted"><AlertCircle size={14}/> Lỗi chặn xuất. Cảnh báo cần đối chiếu. Dữ liệu nguồn không bị sửa.</p>
 </section>
}
