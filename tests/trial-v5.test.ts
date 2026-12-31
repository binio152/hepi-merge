import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import PostalMime from 'postal-mime';
import {unzipSync,strFromU8} from 'fflate';
import {execFileSync} from 'node:child_process';
import {fixture,file} from './multi-fixtures';
import {documentNamesFor,routeRows,preflightMulti,runMultiJob} from '../src/multi-job';
import {packageBatch,allocateBatchFolders} from '../src/batch';
import {readDocxTemplate} from '../src/docx';
import {appendDraftRow,removeDraftRow} from '../src/data-grid';
import {correctCell} from '../src/preflight-fixes';
import {createLightJob,runNextPart,readLightPart,deleteLightJob,LIGHT_MAX_PART_BYTES} from '../src/light-job';
import {nearestAlignment} from '../src/pdf/smart-align';
test('one project generates both personalized PDF/DOCX + single EML per row; exact MIME attachment payloads and ZIP',async()=>{
 const o=await fixture(2);o.config.mode='bundle';o.config.routeColumn='';
 o.config.templates[0].filenamePattern='Thư mời {{Name}}.pdf';o.config.templates[1].filenamePattern='Phiếu {Name}';
 o.config.templates[1].mail=undefined;
 o.config.attachmentRules=[{id:'selected',scope:'selected',rowIds:['row1'],files:[file('Only.txt','SECOND')]}];
 assert.equal(routeRows(o.data,o.config).routes.size,2);
 const audit=await preflightMulti(o);assert.equal(audit.valid,true,JSON.stringify(audit.issues));
 const report=await runMultiJob(o);assert.equal(report.succeeded,2);
 const zip=unzipSync(packageBatch(report));const manifest=JSON.parse(strFromU8(zip['report.json']));
 for(const [i,r] of report.results.entries()){
  const row=o.data.rows[i];assert.equal(r.documents.length,2);
  assert.equal(r.documents[0].filename,'Thư mời '+row.values.Name+'.pdf');
  assert.equal(r.documents[1].filename,'Phiếu '+row.values.Name+'.docx');
  assert.ok(execFileSync('pdftotext',['-layout','-','-'],{input:r.documents[0].bytes,encoding:'utf8'}).includes(row.values.Name));
  assert.ok((await readDocxTemplate(r.documents[1].bytes)).paragraphs[0].text.includes(row.values.Name));
  const mime=await PostalMime.parse(r.eml!.bytes);
  assert.equal(mime.to?.[0].address,row.values.Email);assert.equal(mime.subject,'Hồ sơ '+row.values.Name);
  assert.deepEqual(mime.attachments.slice(0,2).map(a=>a.filename),r.documents.map(d=>d.filename));
  for(let j=0;j<2;j++){assert.deepEqual(new Uint8Array(mime.attachments[j].content as ArrayBuffer),r.documents[j].bytes);assert.deepEqual(zip[manifest.entries[i].files[j].path],r.documents[j].bytes)}
  assert.equal(mime.attachments.some(a=>a.filename==='Only.txt'),i===1);
 }
});
test('name substitution, same-kind same-name conflict, missing variable, generated attachment collision fail closed',async()=>{
 const o=await fixture(1);o.config.mode='bundle';const first=o.config.templates[0];
 o.config.templates.push({...structuredClone(first),id:'pdf2'});
 const row=o.data.rows[0];assert.equal(new Set(documentNamesFor(row,o.config.templates,'same').map(x=>x.normalize('NFKC').toLowerCase())).size,3);
 o.config.templates[0].filenamePattern='{{Missing}}';
 assert.equal((await preflightMulti(o)).valid,false);
 o.config.templates[0].filenamePattern='same';o.config.commonFiles=[file('same.pdf','bad')];
 assert.equal((await preflightMulti(o)).valid,false);
});
test('bundle light checkpoint keeps stable global paths and two docs in one EML across two parts',async()=>{
 const o=await fixture(2);o.config.mode='bundle';o.config.routeColumn='';o.config.email!.documentsOutput='eml-only';o.config.templates[1].mail=undefined;
 const folders=Object.fromEntries(allocateBatchFolders(o.data.rows,o.config.filenameColumn));const job=await createLightJob({data:o.data,config:{multi:o.config,folders}},1);
 try{const run=(snapshot:any,rows:any,signal?:AbortSignal)=>runMultiJob({data:snapshot.data,config:snapshot.config.multi,stageRows:rows,allocatedFolders:snapshot.config.folders,signal,fontBytes:o.fontBytes,maxOutputBytes:LIGHT_MAX_PART_BYTES});
  const one=await runNextPart(job.id,run);assert.equal(one.cursor,1);
  const two=await runNextPart(job.id,run);assert.equal(two.state,'complete');
  for(let i=1;i<=2;i++){const z=unzipSync(new Uint8Array(await(await readLightPart(job.id,i)).arrayBuffer()));const m=JSON.parse(strFromU8(z['report.json']));assert.equal(m.entries[0].folder,folders[o.data.rows[i-1].id]);const mime=await PostalMime.parse(z[m.entries[0].files[0].path]);assert.equal(mime.attachments.filter(a=>/\.(pdf|docx)$/.test(a.filename||'')).length,2)}
 }finally{await deleteLightJob(job.id)}
});
test('editable roster retains source identity and preserves existing edited leading-zero values',async()=>{
 const original=(await fixture(1)).data;const edit=correctCell(original,'row0','Name','0042');const added=appendDraftRow(edit,'M-test');
 assert.equal(added.rows[0].values.Name,'0042');assert.equal(added.rows[1].values.Name,'');assert.notEqual(original.rows[0].values.Name,'0042');
 assert.throws(()=>appendDraftRow(added,'M-test'));assert.equal(removeDraftRow(added,'row0').rows[0].id,'M-test');
});
test('smart alignment aligns close center/edge and ignores distant or rotated candidates',()=>{
 const r={x:10,y:20,width:20,height:8};const a=nearestAlignment({...r,x:10.6,y:31},[{...r,y:32}],1.1);
 assert.ok(Math.abs(a.dx+0.6)<1e-8);assert.equal(a.dy,1);
 assert.equal(nearestAlignment(r,[{...r,x:80,y:80}],1).gx,undefined);assert.equal(nearestAlignment({...r,rotate:1},[r],1).gx,undefined);
});
