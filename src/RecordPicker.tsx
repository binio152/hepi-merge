import {useMemo,useState} from 'react';
import {ChevronLeft,ChevronRight} from 'lucide-react';
import type {DataRow} from './contracts';
const WINDOW=100;
export function RecordPicker({rows,selectedId,onChange,label,disabled=false}:{rows:readonly DataRow[];selectedId:string;onChange:(id:string)=>void;label:string;disabled?:boolean}){
 const [search,setSearch]=useState('');
 const idx=Math.max(0,rows.findIndex(r=>r.id===selectedId));
 const found=useMemo(()=>search.trim()?rows.filter(r=>[r.id,...Object.values(r.values)].some(v=>v.toLocaleLowerCase().includes(search.toLocaleLowerCase()))):null,[rows,search]);
 const windowStart=Math.floor(idx/WINDOW)*WINDOW;
 const options=(found||rows.slice(windowStart,windowStart+WINDOW)).slice(0,WINDOW);
 const selected=rows[idx];const visible=selected&&!options.some(r=>r.id===selected.id)?[selected,...options]:options;
 return <div className="stack-sm">{rows.length>WINDOW&&<label className="field"><input aria-label={'Tìm '+label.toLowerCase()} placeholder="Tìm tên hoặc mã" value={search} disabled={disabled} onChange={e=>setSearch(e.target.value)}/></label>}<label className="field">{label}<select value={selected?.id||''} disabled={disabled} onChange={e=>onChange(e.target.value)}>{!visible.length&&<option value="">Chưa có hồ sơ</option>}{visible.map(r=><option key={r.id} value={r.id}>{r.id} · {Object.values(r.values)[0]}</option>)}</select></label>{rows.length>1&&<div className="row between"><button className="icon-button" type="button" disabled={disabled||idx===0} aria-label="Hồ sơ trước" onClick={()=>onChange(rows[idx-1].id)}><ChevronLeft size={16}/></button><span className="muted">{idx+1}/{rows.length}{found?' · '+found.length+' kết quả':''}</span><button className="icon-button" type="button" disabled={disabled||idx>=rows.length-1} aria-label="Hồ sơ sau" onClick={()=>onChange(rows[idx+1].id)}><ChevronRight size={16}/></button></div>}</div>
}
