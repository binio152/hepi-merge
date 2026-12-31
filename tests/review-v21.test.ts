import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DataRow} from '../src/contracts';
import {filterReviewIssues,rowMatches,reviewFieldValues,recipientOverlapWarnings,collectReviewIssues,profileOutput,reviewFolderPlan,sourceDataWarnings,type ReviewIssue} from '../src/review-model';
import {allocateBatchFolders} from '../src/batch';
const rows:DataRow[]=[
 {id:'S1-R2',values:{Name:'Nguyễn An',Code:'001',Email:' SAME@example.test ',Group:'A'}},
 {id:'S1-R3',values:{Name:'Trần Bình',Code:'001',Email:'same@example.test',Group:'B'}},
 {id:'S1-R5',values:{Name:'Lê Chi',Code:'002',Email:'không hợp lệ',Group:''}},
];
test('V2.1 finds exact row by canonical ID, source value, and normalized Vietnamese; filter never chooses another row',()=>{
 assert.equal(rowMatches(rows[0],'nguyễn an'),true);
 assert.equal(rowMatches(rows[1],'S1-R3'),true);
 assert.equal(rowMatches(rows[2],'001'),false);
 const issues:ReviewIssue[]=[{severity:'warning',message:'Trùng tên',rowId:rows[0].id},{severity:'error',message:'Sai email',rowId:rows[2].id},{severity:'error',message:'Thiếu trường',fieldId:'Name'},{severity:'warning',message:'Kiểu dữ liệu',rowId:rows[1].id}];
 const map=new Map(rows.map(r=>[r.id,r]));assert.deepEqual(filterReviewIssues(issues,'all','trần bình',map),[issues[3]]);assert.deepEqual(filterReviewIssues(issues,'error','S1-R5',map),[issues[1]]);assert.deepEqual(filterReviewIssues(issues,'error','name',map),[issues[2]]);assert.deepEqual(filterReviewIssues(issues,'warning','sai email',map),[]);
});
test('V2.1 flags all repeated recipients across parts without marking invalid ones or blocking valid results',()=>{
 const warnings=recipientOverlapWarnings(rows,'Email');assert.deepEqual(warnings.map(w=>w.rowId),[rows[0].id,rows[1].id]);assert.ok(warnings.every(w=>w.severity==='warning'&&w.code==='duplicate_recipient'));assert.deepEqual(recipientOverlapWarnings(rows,undefined),[]);
 const original:ReviewIssue[]=[{severity:'error',message:'Sai email',code:'invalid_email',rowId:rows[2].id},{severity:'warning',message:'Cũ',code:'duplicate_recipient',rowId:rows[1].id}];
 const collected=collectReviewIssues([...original,original[0]],warnings);assert.equal(collected.length,3);assert.equal(collected[0].code,'invalid_email');assert.equal(collected.filter(i=>i.code==='duplicate_recipient').length,2);assert.equal(original.length,2);
});
test('V2.1 distinguishes exact value, optional blank, required blank, missing column, unbound and ambiguous mapping',()=>{
 const row:DataRow={id:'S1-R3',values:{Name:'Trần Bình',Code:'001',Empty:'',Space:'  '}};
 const fields=[{id:'f1',label:'Name',required:true},{id:'f2',label:'Code'},{id:'f3',label:'Optional'},{id:'f4',label:'Required',required:true},{id:'f5',label:'Missing'},{id:'f6',label:'Unbound'},{id:'f7',label:'Ambiguous'}];
 const bindings=[{fieldId:'f1',column:'Name'},{fieldId:'f2',column:'Code'},{fieldId:'f3',column:'Empty'},{fieldId:'f4',column:'Space'},{fieldId:'f5',column:'NoSuch'},{fieldId:'f7',column:'Code'},{fieldId:'f7',column:'Name'}];
 const got=reviewFieldValues(row,fields,bindings);assert.deepEqual(got.map(x=>x.status),['value','value','empty','required-empty','missing','unbound','ambiguous']);assert.equal(got[1].value,'001');assert.equal(got[6].value,undefined);
});
test('V2.1 preview folder matches canonical global allocation and current standard light slice behavior',()=>{
 const folder=reviewFolderPlan(rows,'Code');assert.deepEqual(folder,allocateBatchFolders(rows,'Code'));assert.equal(folder.get('S1-R3'),'001 (2)');
 const stage=reviewFolderPlan(rows,'Code',1);assert.equal(stage.get('S1-R3'),'001');assert.throws(()=>reviewFolderPlan(rows,'Code',-1),/không hợp lệ/);
});
test('V2.1 partial review survives invalid mail token and exposes correct matched attachments even in EML-only',()=>{
 const input={row:rows[1],folder:'001 (2)',kind:'docx' as const,email:{recipientColumn:'Email',subjectTemplate:'Xin chào {MISSING}',bodyTemplate:'Mã {{Code}}',documentsOutput:'eml-only' as const,sourceLabel:'Nội dung riêng'},files:[{filename:'Chung.pdf',scope:'Tệp chung'},{filename:'B.pdf',scope:'Tệp theo nhóm'}]};
 const got=profileOutput(input);assert.equal(got.document,'001 (2).docx');assert.equal(got.eml,'001 (2).eml');assert.equal(got.emlOnly,true);assert.ok(got.mail?.subjectError?.includes('MISSING'));assert.equal(got.mail?.body,'Mã 001');assert.equal(got.mail?.recipient,'same@example.test');assert.deepEqual(got.files.map(f=>f.filename),['001 (2).docx','Chung.pdf','B.pdf']);assert.equal(got.mail?.sourceLabel,'Nội dung riêng');
 const invalid=profileOutput({...input,row:rows[2],folder:undefined});assert.ok(invalid.nameError);assert.ok(invalid.mail?.recipientError);assert.ok(invalid.files[0].filename.includes('chưa xác định tên'));
 const noMail=profileOutput({row:rows[0],folder:'001',kind:'pdf',files:input.files});assert.deepEqual(noMail.files,[]);assert.equal(noMail.eml,undefined);
});
test('V2.1 carries import warnings to review as non-blocking source diagnostics',()=>{
 const warnings=sourceDataWarnings(['1 tiêu đề trống','1 ô công thức lỗi']);assert.ok(warnings.every(i=>i.severity==='warning'&&i.code==='source_data_notice'&&!i.rowId));assert.equal(warnings[0].message,'Tệp nguồn: 1 tiêu đề trống');
});
