import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {zipSync,strToU8,strFromU8,unzipSync} from 'fflate';
import PostalMime from 'postal-mime';
import {PDFDocument} from '@pdfme/pdf-lib';
import {readDocxTemplate} from '../src/docx';
import {createPdfTemplate,addPdfField} from '../src/pdf/engine';
import {routeRows,preflightMulti,runMultiJob,runOwnedMultiWorkerJob,MultiValidationError,type MultiConfig,type MultiOptions} from '../src/multi-job';
import {packageBatch,allocateBatchFolders} from '../src/batch';
import {createLightJob,runNextPart,readLightPart,deleteLightJob,LIGHT_MAX_PART_BYTES} from '../src/light-job';
import {writeMultiPreset,listMultiPresets,deleteMultiPreset} from '../src/multi-presets';
import {fixture,source,file} from './multi-fixtures';
const fontBytes=new Uint8Array(readFileSync(new URL('../src/pdf/assets/NotoSans-Regular.ttf',import.meta.url)));
test('exact deterministic routing, case, duplicate group, explicit fallback',async()=>{
 const o=await fixture();assert.equal(routeRows(o.data,o.config).routes.size,3);
 o.data.rows[0].values.Group='a';assert.ok(routeRows(o.data,o.config).issues.some(i=>i.code==='route_unmatched'));
 o.config.templates[1].fallback=true;assert.equal(routeRows(o.data,o.config).routes.get('row0')?.id,'docx');
 o.config.templates[0].fallback=true;assert.ok(routeRows(o.data,o.config).issues.some(i=>i.code==='route_default'));
 o.config.templates.forEach(t=>{t.fallback=false;t.match='A'});assert.ok(routeRows(o.data,o.config).issues.some(i=>i.code==='route_duplicate'));
});
test('actual mixed PDF DOCX per row + MIME content, no cross-group attachment, global folder collision handling',async()=>{
 const o=await fixture();const original=structuredClone(o);assert.equal((await preflightMulti(o)).valid,true);
 const result=await runMultiJob({...o,onProgress:p=>{if(p.completed===0){o.data.rows[0].values.Email='wrong@example.invalid';o.config.templates[0].match='B'}}});
 assert.equal(result.succeeded,3);assert.equal(new Set(result.results.map(r=>r.filename.toLowerCase())).size,3);
 const zip=unzipSync(packageBatch(result));const manifest=JSON.parse(strFromU8(zip['report.json']));
 for(const [i,r] of result.results.entries()){
  const row=original.data.rows[i], t=row.values.Group==='A'?'pdf':'docx';assert.equal(r.id,row.id);assert.equal(r.documents.length,1);assert.ok(r.documents[0].filename.endsWith('.'+t));
  const bytes=r.documents[0].bytes;
  if(t==='pdf')assert.ok(execFileSync('pdftotext',['-layout','-','-'],{input:bytes,encoding:'utf8'}).includes(row.values.Name));else assert.ok((await readDocxTemplate(bytes)).paragraphs[0].text.includes(row.values.Name));
  const mail=await PostalMime.parse(r.eml!.bytes);assert.equal(mail.to?.[0].address,row.values.Email);assert.equal(mail.subject,(t==='pdf'?'Hồ sơ ':'Nhóm B ')+row.values.Name);assert.deepEqual(mail.attachments.map(f=>f.filename),[r.documents[0].filename,'Chung.txt',...(t==='docx'?['Nhóm.txt']:[])]);
  assert.deepEqual(new Uint8Array(mail.attachments[0].content as ArrayBuffer),bytes);
  assert.equal(mail.headers.find(h=>h.key==='x-unsent')?.value,'1');
  assert.deepEqual(zip[manifest.entries[i].files[0].path],bytes);
 }
 assert.deepEqual(source,original.config.templates[1].kind==='docx'&&original.config.templates[1].sourceBytes);
});
test('bad recipient, empty required, ambiguous routing, unknown email token, and attachment collision fail closed',async()=>{
 const o=await fixture();
 o.data.rows[0].values.Email='bad';o.data.rows[1].values.Name='';let check=await preflightMulti(o);assert.equal(check.valid,false);assert.ok(check.issues.some(i=>i.code==='invalid_email'));
 o.data.rows[0].values.Email='same@example.invalid';o.data.rows[1].values.Name='Binh';o.data.rows[1].values.Email='same@example.invalid';
 o.config.templates[1].mail={subject:'{Wrong}',body:'Hello'};check=await preflightMulti(o);assert.ok(check.issues.some(i=>i.code==='invalid_mail_template'));assert.ok(check.issues.some(i=>i.code==='duplicate_recipient'&&i.severity==='warning'));
 o.config.templates[1].mail=undefined;o.config.templates[1].files=[file('Chung.txt','wrong')];check=await preflightMulti(o);assert.equal(check.valid,false);await assert.rejects(runMultiJob(o),MultiValidationError);
 o.config.templates[1].files=[];assert.equal((await preflightMulti(o)).valid,true);
});
test('resumable 2+1 parts use exact globally allocated folder names, immutable group configuration, EML-only',async()=>{
 const o=await fixture();o.config.email!.documentsOutput='eml-only';
 const expected=allocateBatchFolders(o.data.rows,o.config.filenameColumn);const job=await createLightJob({data:o.data,config:{multi:o.config,folders:Object.fromEntries(expected)},label:'multi'},2);
 o.config.templates[1].match='unwanted';o.data.rows[0].values.Name='Mutated';
 const runner=runNextPart<{multi:MultiConfig;folders:Record<string,string>}>;const run=(s:any,rows:any,signal?:AbortSignal)=>runMultiJob({data:s.data,config:s.config.multi,stageRows:rows,allocatedFolders:s.config.folders,signal,fontBytes,maxOutputBytes:LIGHT_MAX_PART_BYTES});
 try{
  const first=await runner(job.id,run);assert.equal(first.cursor,2);
  const second=await runner(job.id,run);assert.equal(second.state,'complete');assert.equal(second.succeeded,3);
  const folderNames:string[]=[];
  for(let n=1;n<=2;n++){const z=unzipSync(new Uint8Array(await(await readLightPart(job.id,n)).arrayBuffer()));const m=JSON.parse(strFromU8(z['report.json']));for(const r of m.entries){assert.equal(r.folder,expected.get(r.id));folderNames.push(r.folder);assert.equal(r.outputMode,'eml-only');assert.equal(r.files.length,1);assert.equal(r.files[0].mimeType,'message/rfc822')}}
  assert.equal(new Set(folderNames.map(n=>n.toLowerCase())).size,3);
 }finally{await deleteLightJob(job.id)}
});
test('config-only preset retains template and rule, does not retain row roster, no silent overwrite',async()=>{
 const o=await fixture();await writeMultiPreset('mẫu',o.config);
 try{const [p]=await listMultiPresets();assert.equal(p.config.templates.length,2);assert.equal(p.config.templates[1].mail?.subject,'Nhóm B {Name}');assert.equal('rows' in p.config,false);await assert.rejects(writeMultiPreset('mẫu',o.config));await writeMultiPreset('mẫu',{...o.config,routeColumn:'Name'},true);assert.equal((await listMultiPresets())[0].config.routeColumn,'Name')}finally{await deleteMultiPreset('mẫu')}
});

test('V2.3 dedicated multi worker accepts cloned matching stage rows, rejects substituted row',async()=>{
 const raw=await fixture(),o=structuredClone(raw);
 const stageRows=structuredClone(o.data.rows.slice(0,2));
 const report=await runOwnedMultiWorkerJob({...o,stageRows});assert.equal(report.succeeded,2);assert.equal(report.results.length,2);
 assert.deepEqual(report.results.map(r=>r.id),stageRows.map(r=>r.id));
 stageRows[0].values.Name='Wrong person';
 await assert.rejects(runOwnedMultiWorkerJob({...o,stageRows}),/không khớp/);
});
