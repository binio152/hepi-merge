/** One release acceptance, not npm test. Do not rerun unnecessarily. */
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {unzipSync,strFromU8} from 'fflate';
import PostalMime from 'postal-mime';
import {readDocxTemplate} from '../src/docx';
import {runMultiJob} from '../src/multi-job';
import {packageBatch} from '../src/batch';
import {fixture} from './multi-fixtures';

const o=await fixture(50),started=performance.now();
const report=await runMultiJob(o),elapsed=performance.now()-started;
assert.deepEqual([report.total,report.succeeded,report.failed,report.cancelled],[50,50,0,0]);
const zip=unzipSync(packageBatch(report)),m=JSON.parse(strFromU8(zip['report.json']));
assert.equal(Object.keys(zip).length,102);
const ids=new Set<string>(),docs=new Set<string>(),emails=new Set<string>(),messageIds=new Set<string>();let pdf=0,docx=0,attachmentCount=0;
for(const [i,r] of report.results.entries()){
 const row=o.data.rows[i];assert.equal(r.id,row.id);ids.add(r.id);const isPDF=row.values.Group==='A';const d=r.documents[0],mime=await PostalMime.parse(r.eml!.bytes);
 if(isPDF){pdf++;assert.ok(execFileSync('pdftotext',['-layout','-','-'],{input:d.bytes,encoding:'utf8'}).includes(row.values.Name))}
 else{docx++;assert.equal((await readDocxTemplate(d.bytes)).paragraphs[0].text,'WORD '+row.values.Name)}
 assert.equal(mime.to?.[0].address,row.values.Email);emails.add(row.values.Email);
 assert.equal(mime.subject,(isPDF?'Hồ sơ ':'Nhóm B ')+row.values.Name);
 assert.equal(mime.headers.find(h=>h.key==='x-unsent')?.value,'1');
 assert.ok(mime.messageId);messageIds.add(mime.messageId);
 assert.deepEqual(mime.attachments.map(f=>f.filename),[d.filename,'Chung.txt',...(isPDF?[]:['Nhóm.txt'])]);
 assert.deepEqual(new Uint8Array(mime.attachments[0].content as ArrayBuffer),d.bytes);
 assert.deepEqual(new Uint8Array(mime.attachments[1].content as ArrayBuffer),o.config.commonFiles[0].bytes);
 if(!isPDF)assert.deepEqual(new Uint8Array(mime.attachments[2].content as ArrayBuffer),o.config.templates[1].files[0].bytes);
 attachmentCount+=mime.attachments.length-1;
 docs.add(createHash('sha256').update(d.bytes).digest('hex'));
 assert.deepEqual(zip[m.entries[i].files[0].path],d.bytes);assert.deepEqual(zip[m.entries[i].files[1].path],r.eml!.bytes);
}
assert.deepEqual([pdf,docx,attachmentCount,ids.size,docs.size,emails.size,messageIds.size],[25,25,75,50,50,50,50]);
console.log(JSON.stringify({status:'PASS',records:50,pdf,docx,eml:50,attachmentCount,zipEntries:Object.keys(zip).length,uniqueDocHashes:docs.size,uniqueMessageIds:messageIds.size,generationMs:Math.round(elapsed),totalMs:Math.round(performance.now()-started)}));
