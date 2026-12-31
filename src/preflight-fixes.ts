import type {DataRow,DataSet,FieldBinding} from './contracts';
import type {BatchIssue} from './batch';
import type {AttachmentRule} from './mail/attachment-rules';
import type {ReviewIssue} from './review-model';

/** Explicitly require one additional local file, not the generated document. */
export function missingExtraAttachments(rows:readonly DataRow[],rules:readonly AttachmentRule[],required:boolean):BatchIssue[]{
 if(!required||rules.some(r=>r.scope==='all'&&r.files.some(f=>f.bytes.byteLength>0)))return [];
 const covered=new Set<string>();
 for(const rule of rules)if(rule.scope==='selected'&&rule.files.some(f=>f.bytes.byteLength>0))for(const id of rule.rowIds||[])covered.add(id);
 return rows.filter(row=>!covered.has(row.id)).map(row=>({severity:'error',code:'missing_extra_attachment',rowId:row.id,message:'Thiếu tệp bổ sung bắt buộc cho thư này.'}));
}

/** Apply a single cell override to the in-memory roster; never touch the imported file. */
export function correctCell(data:DataSet,id:string,column:string,value:string):DataSet {
 if(!data.columns.includes(column)||!data.rows.some(r=>r.id===id))throw Error('Hồ sơ hoặc cột không còn trong dữ liệu.');
 if(value.length>32767)throw Error('Giá trị vượt 32.767 ký tự.');
 return {...data,rows:data.rows.map(r=>r.id===id?{...r,values:Object.assign(Object.create(null),r.values,{[column]:value})}:r)};
}

export function preferredCorrectionColumn(issues:readonly ReviewIssue[],bindings:readonly FieldBinding[],recipientColumn?:string,routeColumn?:string):string|undefined{
 for(const issue of issues){
  if(issue.code==='invalid_email'&&recipientColumn)return recipientColumn;
  if(issue.code&&['route_missing_group','route_unmatched'].includes(issue.code)&&routeColumn)return routeColumn;
  if(issue.fieldId){const column=bindings.find(b=>b.fieldId===issue.fieldId)?.column;if(column)return column;}
 }
 return undefined;
}
