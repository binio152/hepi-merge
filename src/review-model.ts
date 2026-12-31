import type {DataRow,FieldBinding} from './contracts';
import {allocateBatchFolders,substituteTokens,type BatchIssue} from './batch';
import {jobOutputName} from './job';
import {normalizeEmailAddress} from './mail';

export type ReviewIssue={severity:'error'|'warning';message:string;rowId?:string;fieldId?:string;code?:string};
export type ReviewField={id:string;label:string;required?:boolean;number?:number};
export type ReviewScope='all'|'error'|'warning';
const normalizeSearch=(value:string)=>value.normalize('NFC').toLocaleLowerCase('vi');
export function rowMatches(row:DataRow,query:string):boolean {
 const q=normalizeSearch(query.trim());
 return !q||[row.id,...Object.values(row.values)].some(v=>normalizeSearch(v).includes(q));
}
export function filterReviewIssues(issues:readonly ReviewIssue[],scope:ReviewScope,query:string,rows:ReadonlyMap<string,DataRow>){
 const q=normalizeSearch(query.trim());
 const matches=new Map<string,boolean>(); const rowMatch=(id:string)=>{if(!matches.has(id))matches.set(id,!!rows.get(id)&&rowMatches(rows.get(id)!,q));return matches.get(id)};
 return issues.filter(i=>(scope==='all'||i.severity===scope)&&(!q||[i.message,i.fieldId||'',i.rowId||''].some(v=>normalizeSearch(v).includes(q))||!!(i.rowId&&rowMatch(i.rowId))));
}
export function recipientOverlapWarnings(rows:readonly DataRow[],recipientColumn:string|undefined):BatchIssue[]{
 if(!recipientColumn)return [];
 const byAddress=new Map<string,DataRow[]>();
 for(const row of rows){
  if(!Object.hasOwn(row.values,recipientColumn))continue;
  let key:string;try{key=normalizeEmailAddress(row.values[recipientColumn],'Người nhận').toLowerCase()}catch{continue}
  const group=byAddress.get(key)||[];group.push(row);byAddress.set(key,group);
 }
 const warnings:BatchIssue[]=[];
 for(const group of byAddress.values())if(group.length>1)for(const row of group){
  warnings.push({severity:'warning',code:'duplicate_recipient',rowId:row.id,message:'Email này xuất hiện ở '+group.length+' hồ sơ đã chọn; kiểm tra có chủ ý.'});
 }
 return warnings;
}
export const sourceDataWarnings=(warnings:readonly string[]):BatchIssue[]=>warnings.map(message=>({severity:'warning',code:'source_data_notice',message:'Tệp nguồn: '+message}));
/** UI consolidation: exact diagnostics remain; one stronger duplicate-recipient warning for every affected row. */
export function collectReviewIssues<T extends ReviewIssue>(issues:readonly T[],recipientWarnings:readonly T[]=[]):T[]{
 const replaced=new Set(recipientWarnings.map(x=>x.rowId));
 const list=[...issues.filter(i=>!(i.code==='duplicate_recipient'&&replaced.has(i.rowId))),...recipientWarnings];
 const seen=new Set<string>();
 return list.filter(i=>{const k=JSON.stringify([i.severity,i.message,i.rowId||'',i.fieldId||'']);if(seen.has(k))return false;seen.add(k);return true});
}
/** Match current standard light-job slicing without suggesting a stable global path for resized parts. */
export function reviewFolderPlan(rows:readonly DataRow[],filenameColumn?:string,stageSize?:number){
 if(!stageSize)return allocateBatchFolders(rows,filenameColumn);
 if(!Number.isInteger(stageSize)||stageSize<1)throw Error('Kích thước phần không hợp lệ.');
 const result=new Map<string,string>();
 for(let off=0;off<rows.length;off+=stageSize)for(const [id,folder] of allocateBatchFolders(rows.slice(off,off+stageSize),filenameColumn))result.set(id,folder);
 return result;
}
export function reviewFieldValues(row:DataRow,fields:readonly ReviewField[],bindings:readonly FieldBinding[]){
 const byField=new Map<string,string[]>();
 for(const binding of bindings){const list=byField.get(binding.fieldId)||[];list.push(binding.column);byField.set(binding.fieldId,list)}
 return fields.map(field=>{
  const cols=byField.get(field.id)||[];
  const column=cols.length===1?cols[0]:undefined;
  const present=column!==undefined&&Object.hasOwn(row.values,column);
  const value=present?row.values[column!]:undefined;
  const status:'ambiguous'|'unbound'|'missing'|'required-empty'|'empty'|'value'=cols.length>1?'ambiguous':!column?'unbound':!present?'missing':!value?.trim()?(field.required?'required-empty':'empty'):'value';
  return {...field,column,value,status};
 });
}
export type ReviewMailConfig={recipientColumn:string;sender?:string;subjectTemplate:string;bodyTemplate:string;documentsOutput?:'with-eml'|'eml-only';sourceLabel?:string};
export type ReviewFile={filename:string;scope:string};
export function profileOutput({row,folder,kind,email,files=[]}:{row:DataRow;folder?:string;kind:'pdf'|'docx';email?:ReviewMailConfig;files?:readonly ReviewFile[]}){
 let document:string|undefined,eml:string|undefined,nameError:string|undefined;
 try{if(!folder)throw Error('Chưa xác định tên thư mục.');document=jobOutputName(folder,kind);if(email)eml=jobOutputName(folder,'eml')}catch(e){nameError=e instanceof Error?e.message:String(e)}
 let mail:undefined|{recipient:string;recipientError?:string;sender?:string;senderError?:string;subject?:string;subjectError?:string;body?:string;bodyError?:string;sourceLabel?:string};
 if(email){
  mail={recipient:Object.hasOwn(row.values,email.recipientColumn)?row.values[email.recipientColumn]:'',sourceLabel:email.sourceLabel};
  try{mail.recipient=normalizeEmailAddress(mail.recipient,'Người nhận')}catch(e){mail.recipientError=e instanceof Error?e.message:String(e)}
  if(email.sender){mail.sender=email.sender;try{mail.sender=normalizeEmailAddress(email.sender,'Người gửi')}catch(e){mail.senderError=e instanceof Error?e.message:String(e)}}
  try{mail.subject=substituteTokens(email.subjectTemplate,row)}catch(e){mail.subjectError=e instanceof Error?e.message:String(e)}
  try{mail.body=substituteTokens(email.bodyTemplate,row)}catch(e){mail.bodyError=e instanceof Error?e.message:String(e)}
 }
 return {folder,document,eml,nameError,mail,emlOnly:email?.documentsOutput==='eml-only',files:email?[{filename:document??'Tài liệu cá nhân hóa (chưa xác định tên)',scope:'Tài liệu tạo mới'},...files]:[]};
}
