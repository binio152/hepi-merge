import {useMemo,useState} from 'react';
import {ChevronLeft,ChevronRight} from 'lucide-react';
import type {DataRow} from './contracts';
import {rowMatches} from './review-model';

const WINDOW=100;
const rowLabel=(row:DataRow)=>row.id+' · '+Object.values(row.values).filter(v=>v.trim()).slice(0,2).map(v=>v.length>60?v.slice(0,57)+'…':v).join(' · ');
export function RecordPicker({rows,selectedId,onChange,label,disabled=false}:{rows:readonly DataRow[];selectedId:string;onChange:(id:string)=>void;label:string;disabled?:boolean}){
 const [search,setSearch]=useState('');
 const idx=Math.max(0,rows.findIndex(r=>r.id===selectedId)),selected=rows[idx];
 const filtered=useMemo(()=>search.trim()?rows.filter(r=>rowMatches(r,search)):rows,[rows,search]);
 const inFilter=filtered.findIndex(r=>r.id===selected?.id);
 const start=Math.floor(Math.max(0,inFilter)/WINDOW)*WINDOW;
 const options=filtered.slice(start,start+WINDOW);
 const pinned=!!selected&&!options.some(r=>r.id===selected.id);
 const visible=pinned?[selected,...options]:options;
 const previous=inFilter>0?filtered[inFilter-1]:undefined;
 const next=inFilter<filtered.length-1?filtered[inFilter+1]:undefined;
 return <div className="record-picker stack-sm">
  {rows.length>1&&<label className="field"><input type="search" aria-label={'Tìm '+label.toLowerCase()} placeholder="Tìm tên, mã hoặc dữ liệu hồ sơ" value={search} disabled={disabled} onChange={e=>setSearch(e.target.value)}/></label>}
  <label className="field">{label}<select aria-label={label} value={selected?.id||''} disabled={disabled||!rows.length} onChange={e=>onChange(e.target.value)}>
   {!visible.length&&<option value="">Chưa có hồ sơ</option>}{visible.map(r=><option key={r.id} value={r.id}>{rowLabel(r)}{pinned&&r.id===selected?.id?' (đang xem, ngoài bộ lọc)':''}</option>)}
  </select></label>
  {rows.length>1&&<div className="row between">
   <button className="icon-button" type="button" disabled={disabled||!previous} aria-label="Hồ sơ trước" onClick={()=>previous&&onChange(previous.id)}><ChevronLeft size={16}/></button>
   <span className="muted" role="status">{search.trim()?(filtered.length?(inFilter>=0?(inFilter+1)+'/'+filtered.length+' kết quả':'Đang xem ngoài bộ lọc · '+filtered.length+' kết quả'):'Không tìm thấy hồ sơ'):idx+1+'/'+rows.length}</span>
   <button className="icon-button" type="button" disabled={disabled||!next} aria-label="Hồ sơ sau" onClick={()=>next&&onChange(next.id)}><ChevronRight size={16}/></button>
  </div>}
 </div>
}
