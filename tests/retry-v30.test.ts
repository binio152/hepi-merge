import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewIssuesCsv,failedRowsCsv,retryRows} from '../src/result-recovery';
import type {BatchReport} from '../src/batch';
const rows=[{id:'S1-R2',values:{Name:'An'}},{id:'S1-R3',values:{Name:'Bình'}},{id:'S1-R4',values:{Name:'Chi'}}];
const report={total:3,completed:2,succeeded:1,failed:1,cancelled:1,aborted:true,results:[
 {id:'S1-R2',filename:'001',status:'success',documents:[]},
 {id:'S1-R3',filename:'002',status:'failed',error:'Thiếu tên',documents:[]},
 {id:'S1-R4',filename:'003',status:'cancelled',error:'Chưa xử lý',documents:[]},
]} satisfies BatchReport;
test('V3 exact current report roster selects failed and cancelled only, not successful, not stale or duplicate roster',()=>{
 assert.deepEqual(retryRows(report,rows),['S1-R3','S1-R4']);
 assert.equal(retryRows(report,rows.slice(0,2)),undefined);
 assert.equal(retryRows(report,[...rows.slice(0,2),{id:'new-id',values:{Name:'Chi'}}]),undefined);
 assert.equal(retryRows(report,[rows[0],rows[1],rows[1]]),undefined);
 assert.equal(retryRows({...report,results:[report.results[0],report.results[1],report.results[1]]},rows),undefined);
 assert.deepEqual(retryRows(report,[...rows].reverse()),['S1-R3','S1-R4']);
});
test('V3 CSV export includes all preflight issues including config, escapes formulas and quotes',()=>{
 const csv=reviewIssuesCsv([{severity:'error',rowId:'S1-R3',code:'invalid_email',message:'Sai "email", dữ liệu'}, {severity:'warning',message:'=hyperlink("X")'}, {severity:'error',message:'Chưa có mẫu'}]);
 assert.ok(csv.startsWith('\uFEFF'));assert.match(csv,/"S1-R3","error","invalid_email"/);assert.match(csv,/Sai ""email"", dữ liệu/);
 assert.match(csv,/"'=hyperlink/);assert.match(csv,/"","error","","","Chưa có mẫu"/);
 const failed=failedRowsCsv(report);assert.doesNotMatch(failed,/S1-R2/);assert.match(failed,/S1-R3/);assert.match(failed,/S1-R4/);
});
