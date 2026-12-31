import {useState} from 'react';
import {FileText,Mail,Paperclip,ShieldCheck} from 'lucide-react';
import type {DataRow,FieldBinding} from './contracts';
import {profileOutput,reviewFieldValues,type ReviewField,type ReviewIssue} from './review-model';
import {CorrectionEditor} from './CorrectionEditor';
import {preferredCorrectionColumn} from './preflight-fixes';

type Props={
 row:DataRow;sourceName:string;sheetName:string;templateName?:string;kind?:'pdf'|'docx';fields?:readonly ReviewField[];bindings?:readonly FieldBinding[];
 output?:ReturnType<typeof profileOutput>&{documents?:string[]};issues:readonly ReviewIssue[];checked:boolean;group?:{column:string;value:string;fallback:boolean};stageHint?:string;
 columns?:readonly string[];recipientColumn?:string;disabled?:boolean;onCorrect?:(column:string,value:string)=>void;onAttachments?:()=>void;
};
const labels={ambiguous:'Liên kết trùng',unbound:'Chưa liên kết',missing:'Thiếu cột','required-empty':'Bắt buộc · trống',empty:'Trống (tùy chọn)',value:''};
export function ProfileReview({row,sourceName,sheetName,templateName,kind,fields=[],bindings=[],output,issues,checked,group,stageHint,columns,recipientColumn,disabled,onCorrect,onAttachments}:Props){
 const [sourceOpen,setSourceOpen]=useState(false);
 const errors=issues.filter(i=>i.severity==='error').length,warnings=issues.length-errors;
 const sourceRow=/^S\d+-R(\d+)$/.exec(row.id)?.[1];
 const mapped=reviewFieldValues(row,fields,bindings);
 return <section id="profile-review" tabIndex={-1} className="profile-review stack-sm" aria-label="Đối chiếu hồ sơ đang chọn">
  <div className="profile-identity"><div><strong>{row.id}{sourceRow?' · Dòng '+sourceRow:''}</strong><small>{sourceName} · {sheetName}</small></div><span className={'review-status '+(errors?'error':warnings?'warning':checked?'good':'muted')}>{errors?errors+' lỗi':warnings?warnings+' cảnh báo':checked?'Đã kiểm tra':'Chưa kiểm tra'}</span></div>
  {issues.slice(0,8).map((i,index)=><div className={'callout '+(i.severity==='error'?'error':'')} key={index}>{i.message}</div>)}{issues.length>8&&<p className="muted">Còn {issues.length-8} mục; xem danh sách lỗi và cảnh báo bên trên.</p>}
  {onCorrect&&columns&&<CorrectionEditor key={row.id} row={row} columns={columns} preferred={preferredCorrectionColumn(issues,bindings,recipientColumn,group?.column)} disabled={disabled} onSave={onCorrect}/>}
  {onAttachments&&issues.some(i=>i.code==='missing_extra_attachment')&&<button type="button" className="btn" disabled={disabled} onClick={onAttachments}><Paperclip size={15}/> Bổ sung tệp</button>}
  <div className="profile-block"><h3><FileText size={17}/> Mẫu và đầu ra</h3>
   {group&&<div className="profile-meta"><span>{group.column||'Cột phân nhóm'}</span><b>{group.value||'(trống)'}{group.fallback?' · Mẫu mặc định':''}</b></div>}
   {templateName&&kind?<><div className="profile-meta"><span>Mẫu {kind.toUpperCase()}</span><b>{templateName}</b></div>
    {output?.nameError?<div className="callout error">{output.nameError}</div>:<><div className="profile-meta"><span>Thư mục dự kiến</span><b>{output?.folder||'—'}</b></div><div className="profile-meta"><span>Tệp {output?.emlOnly?'trong EML':'tài liệu'}</span><b>{output?.documents?.length?output.documents.join(' · '):output?.document||'—'}</b></div>{output?.eml&&<div className="profile-meta"><span>Tệp EML</span><b>{output.eml}</b></div>}</>}
    {stageHint&&<p className="muted">{stageHint}</p>}
   </>:<div className="callout error">Chưa xác định mẫu cho hồ sơ này.</div>}
  </div>
  {!!fields.length&&<div className="profile-block"><h3>Đối chiếu trường và nguồn</h3><div className="profile-fields">
   {mapped.map(f=><div className={'profile-field'+(['ambiguous','unbound','missing','required-empty'].includes(f.status)?' field-error':'')} key={f.id}><div><b>{f.number?f.number+' · ':''}{f.label}</b><small>{f.column?'Cột: '+f.column:'Chưa chọn cột'}</small></div><span className="profile-value">{f.status==='value'?f.value:<span className={f.status==='empty'?'muted':'missing-value'}>{labels[f.status]}</span>}</span></div>)}
  </div></div>}
  {output?.mail&&<div className="profile-block"><h3><Mail size={17}/> Thư nháp EML</h3>
   <p className="muted"><ShieldCheck size={15}/> Chỉ tạo tệp nháp trên thiết bị. Không kết nối dịch vụ mail hoặc tự gửi thư.</p>
   {output.mail.sourceLabel&&<div className="profile-meta"><span>Nội dung thư</span><b>{output.mail.sourceLabel}</b></div>}
   <div className="profile-meta"><span>Đến</span><b>{output.mail.recipient||'Chưa chọn email'}</b></div>{output.mail.recipientError&&<div className="callout error">{output.mail.recipientError}</div>}
   {output.mail.sender&&<div className="profile-meta"><span>Từ</span><b>{output.mail.sender}</b></div>}{output.mail.senderError&&<div className="callout error">{output.mail.senderError}</div>}
   <div className="profile-meta"><span>Tiêu đề</span><b>{output.mail.subject||'Trống'}</b></div>{output.mail.subjectError&&<div className="callout error">{output.mail.subjectError}</div>}
   {output.mail.bodyError?<div className="callout error">{output.mail.bodyError}</div>:<p className="mail-body-preview">{output.mail.body||'Nội dung trống'}</p>}
   <h3><Paperclip size={16}/> Đính kèm ({output.files.length})</h3><ul className="profile-attachments">{output.files.map((f,index)=><li key={index}><span>{f.filename}</span><small>{f.scope}</small></li>)}</ul>
  </div>}
  <details className="profile-source" open={sourceOpen} onToggle={e=>setSourceOpen(e.currentTarget.open)}><summary>Dữ liệu hồ sơ ({Object.keys(row.values).length} cột)</summary>{sourceOpen&&<><p className="muted">Giá trị hiện tại của đợt này; tệp nguồn không bị thay đổi.</p><dl>{Object.entries(row.values).map(([col,val])=><div className="profile-meta" key={col}><dt>{col}</dt><dd>{val||'(trống)'}</dd></div>)}</dl></>}</details>
 </section>
}
