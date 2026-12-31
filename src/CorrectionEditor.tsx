import {useState} from 'react';
import {Pencil,Check,X} from 'lucide-react';
import type {DataRow} from './contracts';
export function CorrectionEditor({row,columns,preferred,disabled,onSave}:{row:DataRow;columns:readonly string[];preferred?:string;disabled?:boolean;onSave:(column:string,value:string)=>void}){
 const [open,setOpen]=useState(false),[column,setColumn]=useState(''),[draft,setDraft]=useState('');
 function choose(c:string){setColumn(c);setDraft(Object.hasOwn(row.values,c)?row.values[c]:'')}
 return <div className="stack-sm">
 {!open?<button className="btn" disabled={disabled||!columns.length} onClick={()=>{choose(preferred&&columns.includes(preferred)?preferred:columns[0]);setOpen(true)}}><Pencil size={15}/> Sửa dữ liệu hồ sơ</button>:<fieldset disabled={disabled} className="bare-fieldset stack-sm">
 <label className="field">Cột cần sửa<select value={column} onChange={e=>choose(e.target.value)}>{columns.map(c=><option key={c}>{c}</option>)}</select></label>
 <label className="field">Giá trị mới<textarea rows={2} maxLength={32767} value={draft} onChange={e=>setDraft(e.target.value)}/></label>
 <div className="row"><button className="btn primary" type="button" onClick={()=>{onSave(column,draft);setOpen(false)}}><Check size={15}/> Áp dụng</button><button className="btn" type="button" onClick={()=>setOpen(false)}><X size={15}/> Hủy</button></div><small className="muted">Chỉ sửa dữ liệu của đợt này, không ghi vào Excel/CSV gốc. Cần kiểm tra lại trước khi xuất.</small>
 </fieldset>}</div>
}
