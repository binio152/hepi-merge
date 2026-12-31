import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import type { DataRow, DataSet } from '../src/contracts';
import { runBatch, type BatchReport } from '../src/batch';
import {
  createLightJob, listLightJobs, getLightJob, runNextPart, readLightPart,
  deleteLightJob, setLightStageSize, fingerprintLightSnapshot, type LightSnapshot,
} from '../src/light-job';

type Config={template:Uint8Array;tag:string};
type Snap=LightSnapshot<Config>;
const DB='hepi-batch-light-jobs';
function data(count=3):DataSet{
  return {columns:['Name','ID'],rows:Array.from({length:count},(_,i)=>({id:'r'+i,values:{Name:'PrivateSample-'+i,ID:'00'+i}})),
    sourceName:'demo.csv',sheetName:'demo',warnings:[]};
}
function snapshot(count=3):Snap{return {data:data(count),config:{template:new Uint8Array([1,2,3,4]),tag:'Original'},label:'Demo'};}
const utf=new TextEncoder();
async function runner(s:Snap,rows:DataRow[],signal?:AbortSignal,_maxOutputBytes?:number):Promise<BatchReport>{
  assert.equal(s.config.tag,'Original');
  assert.deepEqual(Array.from(s.config.template),[1,2,3,4]);
  assert.deepEqual(s.data.rows.map(r=>r.id),rows.map(r=>r.id));
  return runBatch({rows,signal,filenameColumn:'ID',generate:async row=>({
    documents:[{filename:'Record.pdf',mimeType:'application/pdf',bytes:utf.encode('%PDF-1.4\n'+row.values.Name+'\n'+row.values.ID)}],
  })});
}
function erase():Promise<void>{return new Promise((resolve,reject)=>{
  const q=indexedDB.deleteDatabase(DB);q.onsuccess=()=>resolve();q.onerror=()=>reject(q.error);q.onblocked=()=>reject(new Error('database blocked'));
});}
async function request<T>(r:IDBRequest<T>):Promise<T>{return new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function tamper(store:'jobs'|'snapshots'|'parts',key:IDBValidKey,fn:(v:any)=>any){
  const db=await request(indexedDB.open(DB));
  try{const tx=db.transaction(store,'readwrite');const done=new Promise<void>((r,j)=>{tx.oncomplete=()=>r();tx.onabort=()=>j(tx.error);});
    const os=tx.objectStore(store),old=await request(os.get(key));
    const next=fn(old);if(next===undefined)await request(os.delete(key));else await request(os.put(next));
    await done;
  }finally{db.close();}
}
async function unpack(blob:Blob){return unzipSync(new Uint8Array(await blob.arrayBuffer()));}
function manifest(zip:Record<string,Uint8Array>){return JSON.parse(strFromU8(zip['report.json']!));}

test('opt-in snapshot is immutable; two verified parts, metadata-only listing, individual ZIP downloads',async()=>{
  await erase();
  const input=snapshot();
  const job=await createLightJob(input,2);
  assert.equal(job.state,'ready');assert.equal(job.cursor,0);assert.match(job.snapshotId,/^[0-9a-f]{64}$/);
  input.data.rows[0]!.values.Name='Changed';input.config.template[0]=9;input.config.tag='Changed';
  const first=await runNextPart<Config>(job.id,runner);
  assert.equal(first.cursor,2);assert.equal(first.state,'ready');assert.equal(first.parts.length,1);
  assert.equal(first.parts[0]!.start,0);assert.equal(first.parts[0]!.end,2);
  const listed=await listLightJobs();
  assert.equal(listed.length,1);assert.equal(listed[0]!.id,job.id);
  assert.doesNotMatch(JSON.stringify(listed),/PrivateSample|Changed|"template"|"config"/);
  const zip=await unpack(await readLightPart(job.id,1));
  assert.deepEqual(manifest(zip).entries.map((r:any)=>r.id),['r0','r1']);
  assert.match(strFromU8(zip['000/Record.pdf']!),/PrivateSample-0/);
  const complete=await runNextPart<Config>(job.id,runner);
  assert.equal(complete.state,'complete');assert.equal(complete.cursor,3);
  assert.equal(complete.succeeded,3);assert.equal(complete.failed,0);
  assert.deepEqual(complete.parts.map(p=>[p.index,p.start,p.end]),[[1,0,2],[2,2,3]]);
  const second=await unpack(await readLightPart(job.id,2));
  assert.deepEqual(manifest(second).entries.map((r:any)=>r.id),['r2']);
  assert.equal((await runNextPart<Config>(job.id,async()=>{throw new Error('must not run')})).state,'complete');
  await deleteLightJob(job.id);assert.deepEqual(await listLightJobs(),[]);
});

test('single active job, stage size limits and complete jobs retained until explicit deletion',async()=>{
  await erase();
  await assert.rejects(createLightJob(snapshot(),0),/1 đến 10/);
  await assert.rejects(createLightJob(snapshot(),11),/1 đến 10/);
  const bad=snapshot();bad.data.rows[1]!.id=bad.data.rows[0]!.id;
  await assert.rejects(createLightJob(bad),/ID hồ sơ/);
  const first=await createLightJob(snapshot(1),1);
  await assert.rejects(createLightJob(snapshot(1)),/chưa hoàn tất/);
  await runNextPart<Config>(first.id,runner);
  const second=await createLightJob(snapshot(1),1);
  assert.equal((await listLightJobs()).length,2);
  assert.equal((await readLightPart(first.id,1)).type,'application/zip');
  await deleteLightJob(second.id);assert.equal((await listLightJobs()).length,1);
  await deleteLightJob(first.id);
});

test('cancel while processing next part preserves prior ZIP and retries exact uncommitted rows',async()=>{
  await erase();
  const job=await createLightJob(snapshot(3),1);
  await runNextPart<Config>(job.id,runner);
  const ac=new AbortController();
  const paused=await runNextPart<Config>(job.id,async(s,rows,signal)=>{
    assert.deepEqual(rows.map(r=>r.id),['r1']);ac.abort();
    return runner(s,rows,signal);
  },ac.signal);
  assert.equal(paused.state,'paused');assert.equal(paused.cursor,1);assert.equal(paused.parts.length,1);
  await assert.rejects(readLightPart(job.id,2),/chưa được xác minh/);
  assert.deepEqual(manifest(await unpack(await readLightPart(job.id,1))).entries.map((r:any)=>r.id),['r0']);
  const next=await runNextPart<Config>(job.id,async(s,rows,signal)=>{
    assert.deepEqual(rows.map(r=>r.id),['r1']);
    return runner(s,rows,signal);
  });
  assert.equal(next.cursor,2);
  await deleteLightJob(job.id);
});

test('wrong order/row IDs cannot advance cursor; legitimate record failure is explicit in committed manifest',async()=>{
  await erase();
  const job=await createLightJob(snapshot(2),2);
  const invalid=await runNextPart<Config>(job.id,async(s,rows)=>{
    const report=await runner(s,rows);report.results.reverse();return report;
  });
  assert.equal(invalid.state,'error');assert.equal(invalid.cursor,0);assert.match(invalid.message!,/không khớp/);
  const legitimate=await runNextPart<Config>(job.id,async(_s,rows)=>runBatch({rows,generate:async row=>{
    if(row.id==='r1')throw new Error('Lỗi hồ sơ mẫu');
    return {documents:[{filename:'Record.pdf',mimeType:'application/pdf',bytes:utf.encode('%PDF-1.4')} ]};
  }}));
  assert.equal(legitimate.state,'complete');assert.equal(legitimate.cursor,2);assert.equal(legitimate.succeeded,1);assert.equal(legitimate.failed,1);
  const zip=await unpack(await readLightPart(job.id,1));const entries=manifest(zip).entries;
  assert.deepEqual(entries.map((r:any)=>r.status),['success','failed']);assert.deepEqual(entries[1].files,[]);
  await deleteLightJob(job.id);
});

test('part memory failure does not advance; reduce stage size and retry same rows',async()=>{
  await erase();
  const job=await createLightJob(snapshot(3),3);
  const error=await runNextPart<Config>(job.id,async(_s,rows)=>runBatch({rows,maxOutputBytes:5,generate:async()=>({
    documents:[{filename:'Record.pdf',mimeType:'application/pdf',bytes:utf.encode('%PDF-1.4\nDocument')}],
  })}));
  assert.equal(error.state,'error');assert.equal(error.cursor,0);assert.match(error.message!,/giảm số hồ sơ/);
  const resized=await setLightStageSize(job.id,1);assert.equal(resized.stageSize,1);assert.equal(resized.cursor,0);
  const next=await runNextPart<Config>(job.id,runner);assert.equal(next.cursor,1);assert.equal(next.parts[0]!.start,0);
  await deleteLightJob(job.id);
});

test('concurrent IDB lease rejects another writer, resize and deletion while the stage runs',async()=>{
  await erase();
  const job=await createLightJob(snapshot(3),2);
  let release!:()=>void,started!:()=>void;
  const entry=new Promise<void>(r=>started=r),gate=new Promise<void>(r=>release=r);
  const active=runNextPart<Config>(job.id,async(s,rows,signal)=>{started();await gate;return runner(s,rows,signal);});
  await entry;
  assert.equal((await getLightJob(job.id)).state,'running');
  await assert.rejects(runNextPart<Config>(job.id,runner),/cửa sổ khác/);
  await assert.rejects(deleteLightJob(job.id),/cửa sổ khác/);
  await assert.rejects(setLightStageSize(job.id,1),/cửa sổ khác/);
  release();assert.equal((await active).cursor,2);
  await deleteLightJob(job.id);
});

test('modified snapshot bytes are blocked before resuming even if stored snapshot ID is unchanged',async()=>{
  await erase();
  const job=await createLightJob(snapshot(3),1);
  await runNextPart<Config>(job.id,runner);
  await tamper('snapshots',job.id,v=>{v.snapshot.config.template[0]=99;return v});
  let attempted=false;
  const failed=await runNextPart<Config>(job.id,async(...args)=>{attempted=true;return runner(...args);});
  assert.equal(attempted,false);assert.equal(failed.cursor,1);assert.equal(failed.state,'error');assert.match(failed.message!,/đã thay đổi/);
  assert.equal((await readLightPart(job.id,1)).size,failed.parts[0]!.bytes);
  await deleteLightJob(job.id);
});

test('storage readback SHA mismatch never advances; pending ZIP cleaned and successful retry works',async()=>{
  await erase();
  const job=await createLightJob(snapshot(2),1);
  const read=Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer=async function(){
    const bytes=await read.call(this);
    if(this.type==='application/zip'){const a=new Uint8Array(bytes);a[0]^=1;}
    return bytes;
  };
  try{
    const failed=await runNextPart<Config>(job.id,runner);
    assert.equal(failed.state,'error');assert.equal(failed.cursor,0);assert.match(failed.message!,/SHA-256/);
    await assert.rejects(readLightPart(job.id,1),/chưa được xác minh/);
  }finally{Blob.prototype.arrayBuffer=read;}
  const next=await runNextPart<Config>(job.id,runner);
  assert.equal(next.cursor,1);assert.ok(await readLightPart(job.id,1));
  await deleteLightJob(job.id);
});

test('abort during stored-part readback leaves current stage uncommitted',async()=>{
  await erase();
  const job=await createLightJob(snapshot(2),1);
  const ac=new AbortController(),read=Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer=async function(){
    const bytes=await read.call(this);
    if(this.type==='application/zip')ac.abort();
    return bytes;
  };
  try{
    const paused=await runNextPart<Config>(job.id,runner,ac.signal);
    assert.equal(paused.state,'paused');assert.equal(paused.cursor,0);
    await assert.rejects(readLightPart(job.id,1),/chưa được xác minh/);
  }finally{Blob.prototype.arrayBuffer=read;}
  const next=await runNextPart<Config>(job.id,runner);assert.equal(next.cursor,1);
  await deleteLightJob(job.id);
});

test('damaged verified ZIP cannot download; subsequent resume stops before advancing after failed verification',async()=>{
  await erase();
  const job=await createLightJob(snapshot(3),1);
  const first=await runNextPart<Config>(job.id,runner);
  await tamper('parts',[job.id,1],part=>{part.zip=new Blob([new Uint8Array(part.info.bytes)],{type:'application/zip'});return part;});
  await assert.rejects(readLightPart(job.id,1),/không tải|Không tải|bị hỏng/);
  const failed=await runNextPart<Config>(job.id,runner);
  assert.equal(failed.state,'error');assert.equal(failed.cursor,first.cursor);assert.match(failed.message!,/đã hỏng/);
  await deleteLightJob(job.id);
});

test('verified part missing from IDB blocks next stage rather than accepting a hole',async()=>{
  await erase();
  const job=await createLightJob(snapshot(3),1);
  await runNextPart<Config>(job.id,runner);
  await tamper('parts',[job.id,1],()=>undefined);
  const failed=await runNextPart<Config>(job.id,runner);
  assert.equal(failed.state,'error');assert.equal(failed.cursor,1);assert.match(failed.message!,/bị thiếu/);
  await deleteLightJob(job.id);
});

test('deterministic SHA includes row ordering, text and raw binary template',async()=>{
  const x=snapshot(),y=structuredClone(x);
  assert.equal(await fingerprintLightSnapshot(x),await fingerprintLightSnapshot(y));
  y.config.template[0]=8;
  assert.notEqual(await fingerprintLightSnapshot(x),await fingerprintLightSnapshot(y));
  const z=structuredClone(x);z.data.rows.reverse();
  assert.notEqual(await fingerprintLightSnapshot(x),await fingerprintLightSnapshot(z));
});
