import {assertSourceBudget} from './limits';
import type { Attachment, DataSet, DataRow, FieldBinding } from './contracts';
import { allocateBatchFolders, MAX_BATCH_OUTPUT_BYTES, mapFields, preflight, runBatch, safeFilename, substituteTokens, type BatchIssue, type BatchProgress, type PreflightReport } from './batch';
import { createDocxGenerator, DOCX_MIME, type DocxField, type DocxTemplate } from './docx';
import { preflightOwnedDocxJob } from './docx/job';
import { generatePdf, getPdfFields, validatePdfInputs, type PdfTemplate } from './pdf/engine';
import { jobOutputName, preflightOwnedPdfJob, type PdfEmailOptions } from './job';
import { buildEml, normalizeEmailAddress } from './mail';
import {missingExtraAttachments} from './preflight-fixes';
import { prepareAttachmentRules, type AttachmentRule } from './mail/attachment-rules';
export type TemplateRoute = {id:string;name:string;sourceSignature?:string;filenamePattern?:string;match:string;fallback:boolean;bindings:FieldBinding[];mail?:{subject:string;body:string};files:Attachment[]} & (
 {kind:'pdf';template:PdfTemplate} | {kind:'docx';sourceBytes:Uint8Array;template:DocxTemplate;fields:DocxField[]}
);
export type MultiConfig={mode?:'bundle';attachmentRules?:AttachmentRule[];routeColumn:string;templates:TemplateRoute[];filenameColumn?:string;email?:Omit<PdfEmailOptions,'attachmentRules'>;commonFiles:Attachment[];requireExtraAttachment?:boolean};
export type MultiOptions={data:DataSet;config:MultiConfig;stageRows?:readonly DataRow[];/** Immutable global folder plan for a saved stage. */ allocatedFolders?:Readonly<Record<string,string>>;fontBytes?:Uint8Array;maxOutputBytes?:number;maxSourceBytes?:number;signal?:AbortSignal;onProgress?:(p:BatchProgress)=>void};
export const MAX_MULTI_TEMPLATES=8;
const key=(s:string)=>s.normalize('NFC').trim(); // case sensitive; no fuzzy or prefix guessing
const msg=(e:unknown)=>e instanceof Error?e.message:String(e);
const abort=(s?:AbortSignal)=>{if(s?.aborted)throw new DOMException('Đã dừng thao tác.','AbortError')};
const issue=(message:string,code:string,rowId?:string,severity:BatchIssue['severity']='error'):BatchIssue=>({message,code,rowId,severity});
export function routeRows(data:DataSet,config:MultiConfig):{routes:Map<string,TemplateRoute>;issues:BatchIssue[]}{
 const routes=new Map<string,TemplateRoute>(),issues:BatchIssue[]=[],matches=new Map<string,TemplateRoute>(),ids=new Set<string>();
 let fallback:TemplateRoute|undefined;
 if(config.mode!=='bundle'&&(!config.routeColumn||!data.columns.includes(config.routeColumn)))issues.push(issue('Chọn cột dùng để phân nhóm.','route_column'));
 if(!config.templates.length||config.templates.length>MAX_MULTI_TEMPLATES)issues.push(issue('Cần 1–8 mẫu trong một dự án.','route_count'));
 if(!data.rows.length)issues.push(issue('Chưa có hồ sơ.','empty_rows'));
 for(const t of config.templates){
  if(!t.id||ids.has(t.id)||!t.name.trim()){issues.push(issue('ID mẫu trùng, rỗng hoặc thiếu tên mẫu.','route_id'));continue}ids.add(t.id);
  if(config.mode==='bundle')continue;
  if(t.fallback){if(fallback)issues.push(issue('Chỉ được đặt một mẫu mặc định.','route_default'));else fallback=t;continue}
  const k=key(t.match);if(!k){issues.push(issue(t.name+': giá trị nhóm trống.','route_value'));continue}
  if(matches.has(k))issues.push(issue('Giá trị nhóm trùng: '+k+'. Không tự chọn mẫu.','route_duplicate'));else matches.set(k,t);
 }
 if(issues.some(x=>x.severity==='error'))return{routes,issues};
 for(const row of data.rows){
  if(!row.id||routes.has(row.id)){issues.push(issue('ID hồ sơ rỗng hoặc trùng.','route_row_id',row.id));continue}
  if(config.mode==='bundle'){routes.set(row.id,config.templates[0]!);continue}
  if(!Object.hasOwn(row.values,config.routeColumn)||typeof row.values[config.routeColumn]!=='string'){issues.push(issue('Hồ sơ thiếu dữ liệu cột nhóm.','route_missing_group',row.id));continue}
  const group=key(row.values[config.routeColumn]);const t=matches.get(group)||fallback;
  if(!t){issues.push(issue('Chưa có mẫu cho nhóm '+(group||'(trống)')+'.','route_unmatched',row.id));continue}routes.set(row.id,t);
 }
 if(config.mode!=='bundle')for(const t of config.templates)if(![...routes.values()].some(v=>v.id===t.id))issues.push(issue(t.name+': không có hồ sơ áp dụng.','unused_route',undefined,'warning'));
 return{routes,issues};
}
export function mailFor(config:MultiConfig,t:TemplateRoute):PdfEmailOptions|undefined{
 if(!config.email)return undefined;
 return config.mode==='bundle'?{...config.email}:{...config.email,subjectTemplate:t.mail?.subject??config.email.subjectTemplate,bodyTemplate:t.mail?.body??config.email.bodyTemplate}
}
export function multiTemplateSourceBytes(config:MultiConfig):number{
 // Count retained binary data & approximate UTF-16 strings, including parsed schemas/embedded images.
 // Avoid an extra JSON serialization or counting shared object references twice.
 const seen=new WeakSet<object>();
 function count(v:unknown):number{
  if(typeof v==='string')return v.length*2;
  if(!v||typeof v!=='object')return 8;
  if(seen.has(v))return 0;seen.add(v);
  if(v instanceof Uint8Array||v instanceof ArrayBuffer)return v.byteLength;
  if(Array.isArray(v))return v.reduce((n,item)=>n+count(item),0);
  return Object.entries(v).reduce((n,[k,x])=>n+k.length*2+count(x),0);
 }
 return count(config);
}
export function materializeRules(rows:readonly DataRow[],routes:ReadonlyMap<string,TemplateRoute>,config:MultiConfig):AttachmentRule[]{
 if(!config.email)return[];
 const roster=new Set(rows.map(r=>r.id));
 const out:AttachmentRule[]=config.commonFiles.length?[{id:'common',scope:'all',files:config.commonFiles}]:[];
 for(const rule of config.attachmentRules||[]){if(rule.scope==='all')out.push(rule);else{const rowIds=(rule.rowIds||[]).filter(id=>roster.has(id));if(rowIds.length)out.push({...rule,rowIds})}}
 for(const [i,t] of config.templates.entries()){const rowIds=rows.filter(r=>config.mode==='bundle'||routes.get(r.id)?.id===t.id).map(r=>r.id);if(t.files.length&&rowIds.length)out.push({id:'route-'+i,scope:'selected',rowIds,files:t.files})}
 return out;
}
// All paths are deterministic and exactly reused in preflight, preview, attachments and generation.
export function documentNamesFor(row:DataRow, templates:readonly TemplateRoute[],folder:string):string[]{
 const used=new Set<string>(), names:string[]=[];
 for(const t of templates){
  const raw=t.filenamePattern?.trim()?substituteTokens(t.filenamePattern,row):folder;
  if(!raw.trim())throw Error(t.name+': tên tệp sau khi điền bị trống.');
  let name=jobOutputName(raw,t.kind), n=2;const stem=Array.from(name.replace(/\.(pdf|docx)$/i,'')).slice(0,24).join('');
  while(used.has(name.normalize('NFKC').toLowerCase())){
   // Reserve room for a numeric suffix before sanitizing/truncating the final name.
   name=jobOutputName(stem+'-'+n++,t.kind);
   if(n>20)throw Error('Không thể tạo tên tài liệu duy nhất.');
  }
  used.add(name.normalize('NFKC').toLowerCase());names.push(name);
 }
 return names;
}
export function outputFor(row:DataRow,t:TemplateRoute,config:MultiConfig,folder:string){
 const email=mailFor(config,t);
 return {folder,document:documentNamesFor(row,[t],folder)[0],eml:email?jobOutputName(folder,'eml'):undefined,recipient:email?row.values[email.recipientColumn]:undefined,subject:email?substituteTokens(email.subjectTemplate,row):undefined,body:email?substituteTokens(email.bodyTemplate,row):undefined,files:email?[...config.commonFiles,...t.files].map(f=>f.filename):[]};
}
async function prepare(o:MultiOptions){
 abort(o.signal);const {data,config}=o;const routing=routeRows(data,config);const issues=[...routing.issues];const error=(m:string,c:string,r?:string)=>issues.push(issue(m,c,r));
 const rows=o.stageRows??data.rows;const roster=new Map(data.rows.map(r=>[r.id,r]));
 if(rows.some(r=>roster.get(r.id)!==r)||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('Danh sách phần không thuộc hồ sơ gốc.');
 const folders=new Map<string,string>();const folderKeys=new Set(['report.csv','report.json']);try{for(const [id,name] of allocateBatchFolders(data.rows,config.filenameColumn)){const saved=o.allocatedFolders?.[id];if(o.allocatedFolders&&!Object.hasOwn(o.allocatedFolders,id))throw Error('Thiếu thư mục đã xác nhận cho '+id);const resolved=saved??name;const k=resolved.normalize('NFKC').toLowerCase();if(!resolved||safeFilename(resolved)!==resolved||folderKeys.has(k))throw Error('Thư mục đã xác nhận không hợp lệ hoặc trùng.');folders.set(id,resolved);folderKeys.add(k)}}catch(e){error(msg(e),'folder_roster')}
 issues.push(...preflight(data,[],{filenameColumn:config.filenameColumn,recipientColumn:config.email?.recipientColumn}).issues);
 try{assertSourceBudget(multiTemplateSourceBytes(config),o.maxSourceBytes)}catch(e){error(msg(e),'source_cap')}
 const byTemplate=new Map<string,DataRow[]>();for(const r of rows){for(const t of config.mode==='bundle'?config.templates:[routing.routes.get(r.id)]){if(t){const list=byTemplate.get(t.id)||[];list.push(r);byTemplate.set(t.id,list)}}}
 if(!issues.some(i=>i.severity==='error')){
  const recipientSet=new Set<string>();
  if(config.email)for(const r of data.rows){try{const addr=normalizeEmailAddress(r.values[config.email.recipientColumn],'Người nhận').toLowerCase();if(recipientSet.has(addr))issues.push(issue('Email lặp lại; kiểm tra người nhận.','duplicate_recipient',r.id,'warning'));recipientSet.add(addr)}catch(e){error(msg(e),'invalid_email',r.id)}}
  for(const t of config.templates){abort(o.signal);const selected=byTemplate.get(t.id)||[];if(!selected.length)continue;
   if(!fieldsFor(t).length){error(t.name+': chưa có vùng cần điền.','empty_template_fields');continue}
   const p={data:{...data,rows:selected},bindings:t.bindings,email:mailFor(config,t),filenameColumn:config.filenameColumn,signal:o.signal,fontBytes:o.fontBytes,maxOutputBytes:o.maxOutputBytes,maxSourceBytes:o.maxSourceBytes};
   const audit=t.kind==='pdf'?await preflightOwnedPdfJob({...p,template:t.template}):await preflightOwnedDocxJob({...p,sourceBytes:t.sourceBytes,template:t.template,fields:t.fields});
   issues.push(...audit.issues.map(i=>({...i,fieldId:config.mode==='bundle'&&i.fieldId?t.id+':'+i.fieldId:i.fieldId,message:t.name+': '+i.message})));
   if(t.kind==='pdf'&&audit.valid)for(const [index,row] of selected.entries()){abort(o.signal);const found=await validatePdfInputs(t.template,mapFields(row,t.bindings),{fontBytes:o.fontBytes,signal:o.signal});issues.push(...found.map(i=>({...i,rowId:row.id,fieldId:config.mode==='bundle'&&i.fieldId?t.id+':'+i.fieldId:i.fieldId,message:t.name+': '+i.message})));if(index%8===0)await new Promise(r=>setTimeout(r,0))}
  }
 }
 let plan:ReturnType<typeof prepareAttachmentRules>|undefined;
 if(config.email&&!issues.some(i=>i.severity==='error')){
  try{plan=prepareAttachmentRules(materializeRules(rows,routing.routes,config),rows.map(r=>r.id),o.maxSourceBytes);
    issues.push(...plan.warnings.map(m=>issue(m,'attachments',undefined,'warning')));
    if(plan.summary.estimatedExtraEmlBytes>=(o.maxOutputBytes??MAX_BATCH_OUTPUT_BYTES))error('Đính kèm đã vượt giới hạn phần; dùng lô nhỏ hơn.','attachment_budget');
    for(const r of rows){const t=routing.routes.get(r.id)!;try{plan.estimateRow(r.id,documentNamesFor(r,config.mode==='bundle'?config.templates:[t],folders.get(r.id)!).map(filename=>({filename})))}catch(e){error(msg(e),'attachment_conflict',r.id)}}
  }catch(e){error(msg(e),'attachments')}
 }
 if(!issues.some(i=>i.severity==='error'))for(const r of rows){try{documentNamesFor(r,config.mode==='bundle'?config.templates:[routing.routes.get(r.id)!],folders.get(r.id)!)}catch(e){error(msg(e),'invalid_document_name',r.id)}}
 if(config.email&&config.requireExtraAttachment)issues.push(...missingExtraAttachments(rows,materializeRules(rows,routing.routes,config),true));
 return{audit:{valid:!issues.some(i=>i.severity==='error'),issues} as PreflightReport,routes:routing.routes,folders,plan,rows};
}
function snapshot(o:MultiOptions):MultiOptions{
 // The stage row roster is represented by IDs; reconstruct canonical row references after cloning.
 abort(o.signal);assertSourceBudget(multiTemplateSourceBytes(o.config),o.maxSourceBytes);
 const data=structuredClone(o.data),ids=o.stageRows?.map(r=>r.id);const byId=new Map(data.rows.map(r=>[r.id,r]));
 if(ids?.some(id=>!byId.has(id)))throw Error('Hồ sơ phần không thuộc dự án.');
 const originals=new Map(o.data.rows.map(r=>[r.id,r]));
 if(o.stageRows?.some(r=>{const original=originals.get(r.id);return !original||JSON.stringify(original.values)!==JSON.stringify(r.values)}))throw Error('Dữ liệu phần không khớp dự án.');
 return {...o,data,config:structuredClone(o.config),stageRows:ids?.map(id=>byId.get(id)!),allocatedFolders:o.allocatedFolders?structuredClone(o.allocatedFolders):undefined,fontBytes:o.fontBytes?Uint8Array.from(o.fontBytes):undefined};
}
export async function preflightMulti(o:MultiOptions){return (await prepare(snapshot(o))).audit}
export class MultiValidationError extends Error{constructor(readonly issues:BatchIssue[]){super(issues.filter(i=>i.severity==='error').slice(0,3).map(i=>(i.rowId?i.rowId+': ':'')+i.message).join(' | ')||'Kiểm tra chưa đạt.');this.name='MultiValidationError'}}
export async function runMultiJob(request:MultiOptions){
 return runOwnedMultiWorkerJob(snapshot(request));
}
/** Dedicated worker already owns the cloned request. Keep all normal roster checks in prepare. */
export async function runOwnedMultiWorkerJob(o:MultiOptions){
 const byId=new Map(o.data.rows.map(r=>[r.id,r]));
 if(o.stageRows){if(o.stageRows.some(r=>!byId.has(r.id)||JSON.stringify(byId.get(r.id)!.values)!==JSON.stringify(r.values)))throw Error('Dữ liệu phần không khớp dự án.');o={...o,stageRows:o.stageRows.map(r=>byId.get(r.id)!)}}
 const p=await prepare(o);if(!p.audit.valid)throw new MultiValidationError(p.audit.issues);
 const docx=new Map<string,Awaited<ReturnType<typeof createDocxGenerator>>>();
 return runBatch({rows:p.rows,allocatedFolders:p.folders,maxOutputBytes:o.maxOutputBytes,signal:o.signal,onProgress:o.onProgress,
  generate:async(row,folder,signal)=>{abort(signal);await new Promise(r=>setTimeout(r,0));const routed=p.routes.get(row.id)!;
   const templates=o.config.mode==='bundle'?o.config.templates:[routed];const names=documentNamesFor(row,templates,folder);
   const documents:Attachment[]=[];
   for(const [index,t] of templates.entries()){abort(signal);const values=mapFields(row,t.bindings);let bytes:Uint8Array;
    if(t.kind==='pdf')bytes=await generatePdf(t.template,values,{fontBytes:o.fontBytes,signal});
    else{let g=docx.get(t.id);if(!g){g=await createDocxGenerator(t.sourceBytes,t.template,t.fields);docx.set(t.id,g)}bytes=g(values)}
    documents.push({filename:names[index],mimeType:t.kind==='pdf'?'application/pdf':DOCX_MIME,bytes});
   }
   const mail=mailFor(o.config,routed);abort(signal);
   if(!mail)return{documents};
   const eml=await buildEml({recipient:normalizeEmailAddress(row.values[mail.recipientColumn],'Người nhận'),sender:mail.sender||undefined,subject:substituteTokens(mail.subjectTemplate,row),body:substituteTokens(mail.bodyTemplate,row),attachments:p.plan!.resolve(row.id,documents)},jobOutputName(folder,'eml'));
   abort(signal);return mail.documentsOutput==='eml-only'?{documents:[],eml,emlOnly:true}:{documents,eml};
  }});
}
export const fieldsFor=(t:TemplateRoute)=>t.kind==='pdf'?getPdfFields(t.template).map(f=>({id:f.id,label:f.label})):t.fields.map(f=>({id:f.id,label:f.label}));
