import {useEffect,useRef,useState} from 'react';
export function DataGridCell({value,row,column,onCommit,onEnter,disabled}:{value:string;row:string;column:string;onCommit:(value:string)=>void;onEnter:()=>void;disabled:boolean}){
 const [draft,setDraft]=useState(value),cancel=useRef(false),enter=useRef(false);
 useEffect(()=>setDraft(value),[value]);
 return <input className="grid-cell" aria-label={row+' · '+column} value={draft} disabled={disabled} maxLength={32767} onChange={e=>setDraft(e.target.value)} onFocus={e=>{e.currentTarget.select();cancel.current=false;enter.current=false}} onBlur={()=>{if(cancel.current){setDraft(value);cancel.current=false;return}if(draft!==value)onCommit(draft);if(enter.current){enter.current=false;onEnter()}}} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();enter.current=true;e.currentTarget.blur()}else if(e.key==='Escape'){e.preventDefault();cancel.current=true;e.currentTarget.blur()}}}/>;
}
