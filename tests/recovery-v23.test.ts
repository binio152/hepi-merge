import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createLightJob,runNextPart,readLightPart,setLightStageSize,deleteLightJob,LightJobError,type LightJobInfo} from '../src/light-job';
import {runBatch} from '../src/batch';
import {recoveryAdvice} from '../src/recovery-advice';
const data={columns:['Name'],rows:['A','B','C'].map((n,i)=>({id:'r'+(i+1),values:{Name:n}})),warnings:[],sourceName:'sample.csv',sheetName:'Sheet1'};
const enc=new TextEncoder();
test('V2.3 stage budget error preserves verified ZIP; smaller explicit stage resumes at correct row',async()=>{
 const j=await createLightJob({data,config:{value:'original'}},1);
 try{
  const good=async(s:any,rows:any)=>{assert.equal(s.config.value,'original');return runBatch({rows,generate:async(row)=>({documents:[{filename:'record.pdf',mimeType:'application/pdf',bytes:enc.encode(row.id)}]})})};
  const p1=await runNextPart(j.id,good),hash=p1.parts[0].sha256;
  assert.equal(p1.cursor,1);await setLightStageSize(j.id,2);
  const failed=await runNextPart(j.id,async()=>{throw new LightJobError('part-budget','budget')});
  assert.equal(failed.failureCode,'part-budget');assert.equal(failed.cursor,1);assert.equal(failed.parts[0].sha256,hash);
  assert.equal(recoveryAdvice(failed)?.suggestedSize,1);assert.equal(recoveryAdvice(failed)?.blockRetry,false);
  const smaller=await setLightStageSize(j.id,1);assert.equal(smaller.failureCode,undefined);
  assert.equal((await runNextPart(j.id,good)).cursor,2);
  const final=await runNextPart(j.id,good);assert.equal(final.state,'complete');assert.equal(final.succeeded,3);assert.equal(final.parts[0].sha256,hash);
  assert.equal((await readLightPart(j.id,1)).size,p1.parts[0].bytes);
 }finally{await deleteLightJob(j.id)}
});
test('V2.3 guidance distinguishes integrity, quota, one-record cap and completed failures',()=>{
 const base={id:'j',snapshotId:'x',label:'test',createdAt:0,updatedAt:0,total:3,cursor:1,succeeded:1,failed:0,stageSize:2,state:'error',parts:[]} as LightJobInfo;
 assert.equal(recoveryAdvice({...base,failureCode:'snapshot-mismatch'})?.blockRetry,true);
 assert.equal(recoveryAdvice({...base,failureCode:'storage-quota'})?.blockRetry,false);
 assert.equal(recoveryAdvice({...base,failureCode:'part-budget',stageSize:1})?.blockRetry,true);
 assert.match(recoveryAdvice({...base,cursor:3,failed:1,state:'complete'})!.detail,/report.csv/);
});
