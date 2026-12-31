import {csvCell,type BatchReport} from './batch';
import type {DataRow} from './contracts';
import type {ReviewIssue} from './review-model';
const csv=(rows:string[][])=>'\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
export function reviewIssuesCsv(issues:readonly ReviewIssue[]){return csv([['ID hồ sơ','Mức độ','Mã lỗi','Trường','Nội dung'],...issues.map(i=>[i.rowId||'',i.severity,i.code||'',i.fieldId||'',i.message])])}
export function failedRowsCsv(report:BatchReport){return csv([['ID hồ sơ','Thư mục đã dùng','Trạng thái','Lý do'],...report.results.filter(r=>r.status!=='success').map(r=>[r.id,r.filename,r.status,r.error||''])])}
export function retryRows(report:BatchReport,rows:readonly DataRow[]):string[]|undefined{
 if(report.total!==rows.length||report.results.length!==rows.length)return undefined;
 const expected=new Set(rows.map(r=>r.id)),seen=new Set<string>(),failed:string[]=[];
 if(expected.size!==rows.length)return undefined;
 for(const row of report.results){if(!expected.has(row.id)||seen.has(row.id)||!['failed','cancelled','success'].includes(row.status))return undefined;seen.add(row.id);if(row.status!=='success')failed.push(row.id)}
 if(failed.length!==report.failed+report.cancelled||!failed.length)return undefined;
 return failed;
}
