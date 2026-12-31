import {useState} from 'react';
import {Download,ChevronLeft,ChevronRight} from 'lucide-react';
import {failedRowsCsv,retryRows} from './result-recovery';
import type {BatchReport} from './batch';
import type {DataRow} from './contracts';
export function downloadLocalCsv(csv:string,name:string){const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
export function ExportFailures({report,rows,current,busy,onRetry}:{report:BatchReport;rows:readonly DataRow[];current:boolean;busy:boolean;onRetry:(ids:string[])=>void}){
 const [page,setPage]=useState(0);
 const failures=report.results.filter(r=>r.status!=='success');
 const pages=Math.max(1,Math.ceil(failures.length/20)),safePage=Math.min(page,pages-1);
 if(!failures.length)return null;
 const retry=current?retryRows(report,rows):undefined;
 return <section className="review-issues" aria-label="Hồ sơ cần xử lý lại">
 <div className="row between"><strong>Hồ sơ cần xử lý lại</strong><span className="tag">{failures.length} hồ sơ</span></div>
 <p className="muted">Tải ZIP thành công trước. Sửa dữ liệu hoặc cấu hình, kiểm tra lại rồi tạo một đợt riêng chỉ gồm hồ sơ lỗi/chưa xử lý. Không tự gửi thư.</p>
 <div className="row"><button className="btn" type="button" disabled={busy} onClick={()=>downloadLocalCsv(failedRowsCsv(report),'Ho-so-can-xu-ly-lai.csv')}><Download size={15}/> CSV hồ sơ lỗi</button>{retry&&<button className="btn primary" disabled={busy} type="button" onClick={()=>{if(confirm('Chọn '+retry.length+' hồ sơ lỗi/chưa xử lý cho đợt mới? Kết quả trước giữ lại để tải ZIP; cần kiểm tra lại.'))onRetry(retry)}}>Chọn lại {retry.length} hồ sơ</button>}</div>
 {!current&&<p className="muted">Kết quả thuộc đợt trước. Dùng ID trong CSV để đối chiếu, không tự chọn trên dữ liệu đã thay đổi.</p>}
 <div className="review-issue-list">{failures.slice(safePage*20,(safePage+1)*20).map(r=><div className="review-issue error" key={r.id}><div className="review-issue-text"><div><b>{r.id}</b> · {r.status==='cancelled'?'Chưa xử lý':'Lỗi'}</div><div>{r.error||'Kiểm tra lại hồ sơ.'}</div><small>Thư mục: {r.filename}</small></div></div>)}</div>
 {pages>1&&<div className="row between"><button className="icon-button" type="button" aria-label="Trang trước" disabled={safePage===0} onClick={()=>setPage(safePage-1)}><ChevronLeft size={16}/></button><span className="muted">{safePage+1}/{pages}</span><button className="icon-button" type="button" aria-label="Trang sau" disabled={safePage>=pages-1} onClick={()=>setPage(safePage+1)}><ChevronRight size={16}/></button></div>}
 </section>
}
