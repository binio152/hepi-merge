import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {PDFDocument} from '@pdfme/pdf-lib';
import PostalMime from 'postal-mime';
import {addPdfField,createPdfTemplate} from '../src/pdf/engine';
import {correctCell,missingExtraAttachments,preferredCorrectionColumn} from '../src/preflight-fixes';
import {preflightPdfJob,runPdfJob,type PdfJobOptions} from '../src/job';
import type {DataSet} from '../src/contracts';
import {preflightMulti} from '../src/multi-job';

const dataset=():DataSet=>({sourceName:'two.csv',sheetName:'Data',columns:['Name','Email','Group','__proto__'],warnings:[],rows:[{id:'a',values:{Name:'',Email:'invalid',Group:'A'}},{id:'b',values:{Name:'Binh',Email:'b@example.test',Group:'A'}}]});
const attachment={filename:'Info.txt',mimeType:'text/plain',bytes:new TextEncoder().encode('QA')};
test('editing one cell uses exact ID and column, preserves source and arbitrary headers',()=>{
 const original=dataset(),fixed=correctCell(original,'a','Name','An'),proto=correctCell(fixed,'a','__proto__','text');
 assert.equal(original.rows[0].values.Name,'');assert.equal(fixed.rows[0].values.Name,'An');assert.equal(fixed.rows[1],original.rows[1]);assert.equal(proto.rows[0].values.__proto__,'text');assert.equal(Object.getPrototypeOf(proto.rows[0].values),null);
 assert.throws(()=>correctCell(original,'missing','Name','An'));assert.throws(()=>correctCell(original,'a','other','An'));
 assert.equal(preferredCorrectionColumn([{severity:'error',message:'bad',code:'invalid_email'}],[],'Email'),'Email');
});
test('requirement only applies when selected, counts actual per-recipient extras and no generated document',()=>{
 const rows=dataset().rows,rules=[{id:'b',scope:'selected' as const,rowIds:['b'],files:[attachment]}];
 assert.deepEqual(missingExtraAttachments(rows,rules,false),[]);
 assert.deepEqual(missingExtraAttachments(rows,rules,true).map(i=>i.rowId),['a']);
 assert.deepEqual(missingExtraAttachments(rows,[{id:'common',scope:'all',files:[attachment]}],true),[]);
});
test('small PDF/EML flow: detect blank field invalid address missing attachment, correct then export actual EML',async()=>{
 const doc=await PDFDocument.create();doc.addPage([420,280]);let template=await createPdfTemplate(await doc.save());
 template=await addPdfField(template,'text');template.schemas[0][0]={...template.schemas[0][0],name:'name',required:true,width:120,height:10,position:{x:10,y:20}};
 const fontBytes=new Uint8Array(readFileSync(new URL('../src/pdf/assets/NotoSans-Regular.ttf',import.meta.url)));
 const original=dataset(),options:PdfJobOptions={data:original,template,bindings:[{fieldId:'name',column:'Name'}],fontBytes,email:{recipientColumn:'Email',subjectTemplate:'Hi {Name}',bodyTemplate:'Check',requireExtraAttachment:true,attachmentRules:[{id:'b',scope:'selected',rowIds:['b'],files:[attachment]}]}};
 const failed=await preflightPdfJob(options);assert.equal(failed.valid,false);for(const code of ['empty_required','invalid_email','missing_extra_attachment'])assert.ok(failed.issues.some(i=>i.rowId==='a'&&i.code===code),code);
 const fixed=correctCell(correctCell(original,'a','Name','An'),'a','Email','a@example.test');options.data=fixed;options.email!.attachmentRules=[{id:'all',scope:'all',files:[attachment]}];assert.equal((await preflightPdfJob(options)).valid,true);
 const report=await runPdfJob(options);assert.equal(report.succeeded,2);for(const out of report.results){const parsed=await PostalMime.parse(out.eml!.bytes);assert.equal(parsed.to?.[0].address,fixed.rows.find(r=>r.id===out.id)?.values.Email);assert.deepEqual(parsed.attachments.map(f=>f.filename),[out.documents[0].filename,'Info.txt']);}
 assert.equal(original.rows[0].values.Email,'invalid');assert.equal(original.rows[0].values.Name,'');
 const multi=await preflightMulti({data:fixed,config:{routeColumn:'Group',templates:[{id:'a',name:'A',kind:'pdf',template,match:'A',fallback:false,bindings:options.bindings,files:[]}],email:{recipientColumn:'Email',subjectTemplate:'Hi {Name}',bodyTemplate:'Check'},commonFiles:[],requireExtraAttachment:true},fontBytes});
 assert.deepEqual(multi.issues.filter(i=>i.code==='missing_extra_attachment').map(i=>i.rowId),['a','b']);
});
