import {test} from 'node:test';
import assert from 'node:assert/strict';
import {batchBudget,assertSourceBudget,MIB,DESKTOP_BATCH_BYTES,MOBILE_BATCH_BYTES} from '../src/limits';
import {MAX_BATCH_OUTPUT_BYTES,runBatch,packageBatch} from '../src/batch';
import {LIGHT_MAX_PART_BYTES} from '../src/light-job';
import {MAX_EML_ATTACHMENT_BYTES} from '../src/mail';
import {preflightAttachmentCandidate} from '../src/mail/AttachmentEditor';
import {prepareAttachmentRules} from '../src/mail/attachment-rules';
test('desktop/mobile budgets and unchanged hard per-message/stage safety',()=>{
 assert.equal(batchBudget(false),128*MIB);assert.equal(batchBudget(true),64*MIB);
 assert.equal(MAX_BATCH_OUTPUT_BYTES,DESKTOP_BATCH_BYTES);assert.equal(LIGHT_MAX_PART_BYTES,32*MIB);assert.equal(MAX_EML_ATTACHMENT_BYTES,32*MIB);
 assert.doesNotThrow(()=>assertSourceBudget(128*MIB));assert.throws(()=>assertSourceBudget(128*MIB+1));
 assert.doesNotThrow(()=>assertSourceBudget(64*MIB,MOBILE_BATCH_BYTES));assert.throws(()=>assertSourceBudget(64*MIB+1,MOBILE_BATCH_BYTES));
 assert.throws(()=>assertSourceBudget(1,DESKTOP_BATCH_BYTES+1));
});
test('metadata rejects overflow before reading and reserves every generated document',()=>{
 const rows=[{id:'r',values:{Name:'A'}}];const files=Array.from({length:62},(_,i)=>({name:i+'.txt',size:1}));
 assert.deepEqual(preflightAttachmentCandidate([],rows,'all',[],files,128*MIB,2),['r']);
 assert.throws(()=>preflightAttachmentCandidate([],rows,'all',[],[...files,{name:'too-many.txt',size:1}],128*MIB,2),/62/);
 assert.throws(()=>preflightAttachmentCandidate([],rows,'all',[],[{name:'oversize.txt',size:32*MIB-1}],128*MIB,2),/32 MiB/);
 assert.throws(()=>preflightAttachmentCandidate([],rows,'all',[],[{name:'source.txt',size:11}],10),/Tổng các tệp nguồn/);
 const plan=prepareAttachmentRules([],['r']);
 assert.ok(plan.estimateRow('r',[{filename:'template.pdf',byteLength:18*MIB}]).warnings.length>0);
 assert.throws(()=>plan.estimateRow('r',[{filename:'template.pdf',byteLength:32*MIB+1}]),/32 MiB/);
});
test('normal export honors explicitly selected budget without allocating huge fixtures',async()=>{
 const row={id:'r',values:{Name:'A'}};
 const calculate=(limit:number)=>runBatch({rows:[row],maxOutputBytes:limit,generate:async()=>({documents:[{filename:'doc.txt',mimeType:'text/plain',bytes:new Uint8Array(10)}]})});
 assert.equal((await calculate(9)).failed,1);const report=await calculate(10);assert.equal(report.succeeded,1);
 assert.throws(()=>packageBatch(report,9));assert.ok(packageBatch(report,10).length>10);
});

import 'fake-indexeddb/auto';
import {stagePayloadBudget,storedPartZipBudget,outputPartitionHint,parseStageInput,partitionCounts,shrinkStageSize,clampStageSize} from '../src/limits';
import {createLightJob,runNextPart,readLightPart,deleteLightJob,setLightStageSize} from '../src/light-job';
test('92 recipients capped at 10 retain ordered groups; reject invalid input and cap conflicts',()=>{
 assert.deepEqual(partitionCounts(92,10),[10,10,10,10,10,10,10,10,10,2]);
 for(const s of ['0','-1','NaN','11','1.5','Infinity','1e2',''])assert.equal(parseStageInput(s),null);
 assert.equal(parseStageInput('10'),10);assert.throws(()=>partitionCounts(92,0));assert.throws(()=>partitionCounts(92,11));
 assert.equal(shrinkStageSize(10),5);assert.equal(shrinkStageSize(5),2);assert.equal(shrinkStageSize(2),1);assert.equal(shrinkStageSize(1),null);
 const hint=outputPartitionHint(128*1024,Array(100).fill(25*MIB),true,false,DESKTOP_BATCH_BYTES);
 assert.equal(hint.splitRecommended,true);assert.equal(hint.suggestedSize,1);assert.equal(hint.oneTooLarge,false);
 assert.equal(outputPartitionHint(128*1024,[25*MIB],true,false,MOBILE_BATCH_BYTES).oneTooLarge,true);
});
test('only a desktop single-recipient ZIP has 64 MiB envelope; tiny staged export passes exact cap to runner',async()=>{
 assert.equal(stagePayloadBudget(DESKTOP_BATCH_BYTES,1),64*MIB);assert.equal(stagePayloadBudget(DESKTOP_BATCH_BYTES,2),32*MIB);
 assert.equal(stagePayloadBudget(MOBILE_BATCH_BYTES,1),32*MIB);assert.equal(storedPartZipBudget(1),66*MIB);assert.equal(storedPartZipBudget(2),34*MIB);
 const data={rows:[{id:'r',values:{Name:'A'}}],columns:['Name'],sourceName:'demo.csv',sheetName:'data',warnings:[]};
 const job=await createLightJob({data,config:{}},1);
 try{
  const result=await runNextPart(job.id,async(_s,rows,_signal,cap)=>{assert.equal(cap,64*MIB);return runBatch({rows,maxOutputBytes:cap,generate:async()=>({documents:[{filename:'small.txt',mimeType:'text/plain',bytes:new Uint8Array([1,2,3])}]})})},undefined,true);
  assert.equal(result.state,'complete');assert.equal(result.succeeded,1);assert.equal((await readLightPart(job.id,1)).size,result.parts[0].bytes);
 }finally{await deleteLightJob(job.id)}
});
test('RAM hint is coarse, optional and conservative; manual max stays separate from recommendation',()=>{
 const unknown=outputPartitionHint(128*1024,[0,0],false,false,DESKTOP_BATCH_BYTES);
 const low=outputPartitionHint(128*1024,[0,0],false,false,DESKTOP_BATCH_BYTES,4);
 const high=outputPartitionHint(128*1024,[0,0],false,false,DESKTOP_BATCH_BYTES,8);
 assert.equal(unknown.suggestedSize,3);assert.equal(low.suggestedSize,3);assert.equal(high.suggestedSize,10);
 assert.equal(unknown.byteSafeSize,10);assert.equal(high.byteSafeSize,10);
 assert.equal(outputPartitionHint(128*1024,[25*MIB],true,false,DESKTOP_BATCH_BYTES,8).suggestedSize,1);
});
test('recommendation is a hard max; lower choices preserved; stored job cannot raise beyond maximum',async()=>{
 assert.equal(clampStageSize(8,3),3);assert.equal(clampStageSize(1,3),1);assert.equal(clampStageSize(3,3),3);
 assert.equal(parseStageInput('4',3),null);assert.equal(parseStageInput('3',3),3);assert.equal(parseStageInput('1',3),1);
 const data={rows:[{id:'r',values:{Name:'A'}}],columns:['Name'],sourceName:'demo.csv',sheetName:'data',warnings:[]};
 const j=await createLightJob({data,config:{}},2,3);
 try{assert.equal(j.maxStageSize,3);await assert.rejects(()=>setLightStageSize(j.id,4),/tối đa/);assert.equal((await setLightStageSize(j.id,1)).stageSize,1);assert.equal((await setLightStageSize(j.id,3)).stageSize,3)}finally{await deleteLightJob(j.id)}
});
