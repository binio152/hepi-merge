import {useMemo,useState} from 'react';
import type {DataScope,ParseOptions,WorkbookSource} from './batch';
type Draft={sheetName:string;range:string;headerRow:string;columns?:string[]};
export function draftScope(scope:DataScope):Draft{return {...scope,headerRow:String(scope.headerRow),columns:scope.columns.length?[...scope.columns]:undefined}}
export type WorkbookDraft=Draft;
export function WorkbookPicker({source,draft,onChange,onApply,dirty,disabled}:{source:WorkbookSource;draft:Draft;onChange:(d:Draft)=>void;onApply:(options:ParseOptions)=>void;dirty:boolean;disabled:boolean}){
 const [colSearch,setColSearch]=useState('');
 const geometry=useMemo(()=>{try{return {value:source.describe({sheetName:draft.sheetName,range:draft.range,headerRow:Number(draft.headerRow)})}}catch(e){return{error:e instanceof Error?e.message:String(e)}}},[source,draft.sheetName,draft.range,draft.headerRow]);
 const cols=geometry.value?.columns||[];
 const picked=new Set(draft.columns??cols.map(c=>c.letter));
 const filtered=cols.filter(c=>(c.letter+' '+c.name).toLowerCase().includes(colSearch.trim().toLowerCase()));
 const count=cols.filter(c=>picked.has(c.letter)).length;
 const invalid=!!geometry.error||count===0;
 const large=(geometry.value?.rowCount??0)+1>20000||((geometry.value?.rowCount??0)+1)*count>1_000_000;
 const update=(d:Draft)=>{onChange(d)};
 function selectSheet(name:string){setColSearch('');update(draftScope(source.defaultScope(name)))}
 function setRange(range:string){const m=range.trim().match(/^[A-Za-z]{1,3}([1-9][0-9]{0,6})(?::[A-Za-z]{1,3}([1-9][0-9]{0,6}))?$/);const header=Number(draft.headerRow);update({...draft,range,headerRow:m&&(header<Number(m[1])||header>Number(m[2]||m[1]))?m[1]:draft.headerRow,columns:undefined})}
 function toggle(letter:string){const next=new Set(picked);next.has(letter)?next.delete(letter):next.add(letter);update({...draft,columns:cols.filter(c=>next.has(c.letter)).map(c=>c.letter)})}
 return <div className="stack-sm workbook-picker">
 <label className="field">Sheet<select value={draft.sheetName} disabled={disabled} onChange={e=>selectSheet(e.target.value)}>{source.sheets.map(s=><option key={s.name} value={s.name}>{s.name}{!s.range?' (trống)':''}</option>)}</select></label>
 <div className="row import-scope-row"><label className="field">Phạm vi Excel<input aria-label="Phạm vi Excel" placeholder="A1:H40" value={draft.range} disabled={disabled} onChange={e=>setRange(e.target.value)}/></label><label className="field">Dòng tiêu đề<input aria-label="Dòng tiêu đề" type="number" min="1" max="1048576" value={draft.headerRow} disabled={disabled} onChange={e=>update({...draft,headerRow:e.target.value,columns:undefined})}/></label></div>
 <small className="muted">Vùng có dữ liệu: {source.sheets.find(s=>s.name===draft.sheetName)?.range||'—'} · Dòng tiêu đề tính theo Excel</small>
 <details><summary>Chọn cột ({count}/{cols.length})</summary><div className="stack-sm"><label className="field">Tìm cột<input type="search" value={colSearch} disabled={disabled} onChange={e=>setColSearch(e.target.value)} placeholder="Tên hoặc ký tự cột"/></label>
 <div className="row"><button type="button" className="btn" disabled={disabled||!cols.length} onClick={()=>update({...draft,columns:undefined})}>Chọn tất cả</button><button type="button" className="btn" disabled={disabled||!count} onClick={()=>update({...draft,columns:[]})}>Bỏ chọn</button></div>
 <div className="import-columns">{filtered.slice(0,40).map(c=><label className="row" key={c.letter}><input type="checkbox" checked={picked.has(c.letter)} disabled={disabled} onChange={()=>toggle(c.letter)}/><span><b>{c.letter}</b> · {c.name}</span></label>)}</div>{filtered.length>40&&<small className="muted">Hiện 40 cột; tìm theo tên/ký tự cột để chọn các cột khác.</small>}</div></details>
 {geometry.error&&<div className="callout error">{geometry.error}</div>}{large&&<div className="callout error">Vùng quá lớn; thu hẹp phạm vi hoặc bỏ cột để còn tối đa 1.000.000 ô và 20.000 dòng.</div>}
 {!invalid&&!large&&<small className="muted">{geometry.value?.rowCount} dòng dự kiến · {count} cột · Bỏ qua các dòng trống</small>}
 {dirty&&<div className="callout">Chưa áp dụng lựa chọn mới.</div>}
 <button type="button" className="btn primary full" disabled={disabled||invalid||large||!dirty} onClick={()=>onApply({sheetName:draft.sheetName,range:draft.range,headerRow:Number(draft.headerRow),columns:draft.columns})}>Áp dụng vùng dữ liệu</button>
 </div>
}
