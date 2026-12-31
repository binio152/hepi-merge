/**
 * Opt-in local checkpoint export. The application's caller must obtain the user's consent
 * to store the selected dataset, template/config and output parts on this device.
 * A part is never exposed or counted until it is written and its SHA-256 readback matches.
 */
import type { DataRow, DataSet } from './contracts';
import {LIGHT_PART_BYTES,DESKTOP_BATCH_BYTES,MOBILE_BATCH_BYTES,stagePayloadBudget,storedPartZipBudget,MIB} from './limits';
import { packageBatch, type BatchReport } from './batch';

export const LIGHT_DEFAULT_STAGE_SIZE = 5;
export const LIGHT_MAX_STAGE_SIZE = 10;
export const LIGHT_MAX_PART_BYTES = LIGHT_PART_BYTES;
const DB_NAME = 'hepi-batch-light-jobs';
const DB_VERSION = 1;
const LEASE_MS = 60_000;
const HEARTBEAT_MS = 15_000;
const SHA = /^[0-9a-f]{64}$/u;
const encoder = new TextEncoder();
// Per-document session cache: a browser reload verifies each existing ZIP once, one at a time.
const verifiedStages = new Map<string,{snapshotId:string; parts:Map<number,string>}>();

export type LightSnapshot<C = unknown> = { data: DataSet; config: C; label?: string };
export type LightJobState = 'ready' | 'running' | 'paused' | 'error' | 'complete';
export type LightPartInfo = {
  index: number;
  start: number;
  end: number;
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  bytes: number;
  sha256: string;
  filename: string;
  createdAt: number;
};
export type LightJobInfo = {
  id: string;
  snapshotId: string;
  label: string;
  createdAt: number;
  updatedAt: number;
  total: number;
  cursor: number;
  succeeded: number;
  failed: number;
  stageSize: number;
  maxStageSize?:number;
  state: LightJobState;
  message?: string;
  failureCode?: string;
  parts: LightPartInfo[];
};
export type LightRunner<C = unknown> = (
  snapshot: LightSnapshot<C>,
  rows: DataRow[],
  signal?: AbortSignal,
  maxOutputBytes?:number
) => Promise<BatchReport>;

type Lease = { token: string; expiresAt: number; mode: 'web' | 'idb' };
type StoredJob = LightJobInfo & { version: 1; lease?: Lease; };
type StoredSnapshot<C = unknown> = { jobId: string; snapshotId: string; snapshot: LightSnapshot<C> };
type StoredPart = { jobId: string; index: number; snapshotId: string; token: string; verified: boolean; info: LightPartInfo; zip: Blob; };
type DbStore = 'jobs' | 'snapshots' | 'parts';

export class LightJobError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name='LightJobError'; }
}
const fail = (code: string, message: string): never => { throw new LightJobError(code,message); };
const busy = ():never=>fail('busy','Đợt xử lý đang chạy ở một cửa sổ khác. Hãy chờ đợt hiện tại dừng rồi tiếp tục.');
function explanation(error: unknown):string {
  if(error instanceof DOMException && error.name==='QuotaExceededError') return 'Bộ nhớ lưu trữ trên thiết bị không đủ. Tải các phần đã tạo, xóa dữ liệu không cần thiết hoặc giảm số hồ sơ mỗi phần.';
  return (error instanceof Error ? error.message || error.name : String(error)).slice(0,500);
}
function failureCode(error:unknown):string{
  if(error instanceof LightJobError)return error.code;
  if(error instanceof DOMException&&error.name==='QuotaExceededError')return 'storage-quota';
  // Public validation errors from PDF, DOCX and multi worker carry structured issue codes.
  if(error instanceof Error&&'issues' in error&&Array.isArray(error.issues)&&error.issues.some(i=>i?.severity==='error'&&['attachment_batch_budget','attachment_budget'].includes(i.code)))return 'part-budget';
  return 'processing';
}
function abortIfNeeded(signal?:AbortSignal):void {
  if(signal?.aborted) throw new DOMException('Đã dừng xử lý.','AbortError');
}
function validateStageSize(size:number):void {
  if(!Number.isInteger(size)||size<1||size>LIGHT_MAX_STAGE_SIZE)fail('invalid-stage-size','Mỗi phần phải có từ 1 đến 10 hồ sơ.');
}
function int(value:unknown,min=0):value is number {
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=min;
}
function same(a:unknown,b:unknown):boolean {return JSON.stringify(a)===JSON.stringify(b);}
function token():string{
  if(typeof crypto==='undefined'||!crypto.subtle||!crypto.randomUUID)fail('unsupported','Cần trình duyệt hỗ trợ Web Crypto để lưu đợt an toàn.');
  return crypto.randomUUID();
}
async function hashBytes(input:Uint8Array|ArrayBuffer):Promise<string> {
  if(typeof crypto==='undefined'||!crypto.subtle)fail('unsupported','Trình duyệt không hỗ trợ xác minh SHA-256.');
  const bytes = input instanceof ArrayBuffer ? input : input.buffer instanceof ArrayBuffer
    ? new Uint8Array(input.buffer,input.byteOffset,input.byteLength) : Uint8Array.from(input);
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}

async function canonical(value:unknown, parents=new Set<object>()):Promise<unknown>{
  if(value===undefined)return ['undefined'];
  if(value===null)return ['null'];
  if(typeof value==='string')return ['string',value];
  if(typeof value==='boolean')return ['boolean',value];
  if(typeof value==='number'){
    if(!Number.isFinite(value))fail('invalid-snapshot','Mẫu chứa dữ liệu số không hợp lệ.');
    return ['number',Object.is(value,-0)?'-0':String(value)];
  }
  if(value instanceof Uint8Array||value instanceof ArrayBuffer)return ['bytes',value.byteLength,await hashBytes(value)];
  if(typeof value!=='object'||value===null)fail('invalid-snapshot','Cấu hình không thể lưu trên thiết bị.');
  if(parents.has(value as object))fail('invalid-snapshot','Cấu hình bị lặp tham chiếu.');
  parents.add(value as object);
  try{
    if(Array.isArray(value)){
      const values:unknown[]=[];
      for(const item of value)values.push(await canonical(item,parents));
      return ['array',values];
    }
    if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)fail('invalid-snapshot','Mẫu chứa loại dữ liệu chưa được hỗ trợ.');
    const record=value as Record<string,unknown>,pairs:unknown[]=[];
    for(const key of Object.keys(record).sort())pairs.push([key,await canonical(record[key],parents)]);
    return ['object',pairs];
  }finally{parents.delete(value as object);}
}
function validateData(data:DataSet):void {
  if(!data||!Array.isArray(data.rows)||!data.rows.length||data.rows.length>20_000||!Array.isArray(data.columns)||
    !data.columns.length||data.columns.length>512||data.rows.length*data.columns.length>1_000_000||
    !data.columns.every(c=>typeof c==='string'&&!!c.trim())||new Set(data.columns).size!==data.columns.length||
    typeof data.sourceName!=='string'||typeof data.sheetName!=='string'||!Array.isArray(data.warnings)||!data.warnings.every(x=>typeof x==='string')){
    fail('invalid-snapshot','Danh sách hồ sơ không hợp lệ.');
  }
  const ids=new Set<string>(),columns=new Set(data.columns);
  for(const row of data.rows){
    if(!row||typeof row.id!=='string'||!row.id.trim()||ids.has(row.id)||!row.values||typeof row.values!=='object'||Array.isArray(row.values)){
      fail('invalid-snapshot','Danh sách có ID hồ sơ rỗng hoặc trùng.');
    }
    ids.add(row.id);
    for(const c of data.columns)if(!Object.hasOwn(row.values,c)||typeof row.values[c]!=='string')fail('invalid-snapshot','Hồ sơ thiếu cột dữ liệu.');
    if(Object.keys(row.values).some(c=>!columns.has(c)))fail('invalid-snapshot','Hồ sơ có cột dữ liệu ngoài danh sách.');
  }
}
/** Hash original, immutable values and config including PDF/DOCX binary bytes.
 * Rows are separately hashed in short chunks to avoid expanding large typed arrays or a giant JSON string.
 */
export async function fingerprintLightSnapshot(snapshot:LightSnapshot):Promise<string> {
  validateData(snapshot.data);
  if(snapshot.label!==undefined&&typeof snapshot.label!=='string')fail('invalid-snapshot','Tên đợt xử lý không hợp lệ.');
  const {rows,...dataMeta}=snapshot.data;
  const rowHashes:string[]=[];
  for(let off=0;off<rows.length;off+=100){
    rowHashes.push(await hashBytes(encoder.encode(JSON.stringify(rows.slice(off,off+100).map(row=>[row.id,snapshot.data.columns.map(column=>row.values[column])])))));
  }
  const config=await canonical(snapshot.config);
  return hashBytes(encoder.encode(JSON.stringify(['hepi-batch-light-v1',await canonical(dataMeta),rowHashes,config,snapshot.label??null])));
}

async function openDb():Promise<IDBDatabase>{
  if(typeof indexedDB==='undefined')fail('unsupported','Trình duyệt không hỗ trợ lưu tiến độ trên thiết bị.');
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,DB_VERSION);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains('jobs'))db.createObjectStore('jobs',{keyPath:'id'});
      if(!db.objectStoreNames.contains('snapshots'))db.createObjectStore('snapshots',{keyPath:'jobId'});
      if(!db.objectStoreNames.contains('parts')){
        const store=db.createObjectStore('parts',{keyPath:['jobId','index']});
        store.createIndex('byJob','jobId',{unique:false});
      }
    };
    request.onerror=()=>reject(request.error??new Error('Không mở được bộ nhớ tiến độ.'));
    request.onblocked=()=>reject(new LightJobError('blocked','Một cửa sổ khác đang dùng bộ nhớ tiến độ. Hãy đóng cửa sổ đó rồi thử lại.'));
    request.onsuccess=()=>resolve(request.result);
  });
}
function req<T>(request:IDBRequest<T>):Promise<T>{return new Promise((resolve,reject)=>{
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error??new Error('Không đọc/ghi được bộ nhớ tiến độ.'));
});}
async function tx<T>(db:IDBDatabase,stores:DbStore[],mode:IDBTransactionMode,work:(transaction:IDBTransaction)=>Promise<T>,signal?:AbortSignal):Promise<T>{
  abortIfNeeded(signal);
  const t=db.transaction(stores,mode);
  const cancel=()=>{try{t.abort()}catch{/* completion already crossed the commit boundary */}};
  signal?.addEventListener('abort',cancel,{once:true});
  const done=new Promise<void>((resolve,reject)=>{
    t.oncomplete=()=>resolve();
    t.onerror=()=>reject(t.error??new Error('Lỗi lưu tiến độ.'));
    t.onabort=()=>reject(t.error??new Error('Giao dịch lưu tiến độ bị hủy.'));
  });
  // Avoid a rejected completion being treated as unhandled before our awaited IDB requests settle.
  void done.catch(()=>{});
  try{const result=await work(t);await done;return result;}
  catch(error){try{t.abort()}catch{/* transaction already completed or aborted */}await done.catch(()=>{});throw error;}
  finally{signal?.removeEventListener('abort',cancel);}
}
async function withDb<T>(action:(db:IDBDatabase)=>Promise<T>):Promise<T>{
  const db=await openDb();
  try{return await action(db);}finally{db.close();}
}
async function withJobLock<T>(jobId:string,fn:(mode:Lease['mode'])=>Promise<T>):Promise<T>{
  if(typeof navigator!=='undefined'&&navigator.locks?.request){
    return navigator.locks.request('hepi-batch-light-'+jobId,{mode:'exclusive',ifAvailable:true},lock=>{
      if(!lock)return busy();
      return fn('web');
    });
  }
  // Older browser: the transactional, expiring IDB lease below protects every commit.
  return fn('idb');
}
function assertJob(x:unknown):StoredJob{
  const job=x as StoredJob;
  if(!job||job.version!==1||typeof job.id!=='string'||!job.id||typeof job.snapshotId!=='string'||!SHA.test(job.snapshotId)||
    typeof job.label!=='string'||!int(job.createdAt)||!int(job.updatedAt)||!int(job.total,1)||!int(job.cursor)||job.cursor>job.total||
    !int(job.succeeded)||!int(job.failed)||job.succeeded+job.failed!==job.cursor||
    !['ready','running','paused','error','complete'].includes(job.state)||!Array.isArray(job.parts)||
    (job.cursor===job.total)!==(job.state==='complete')){
    return fail('corrupt-job','Thông tin đợt lưu bị thiếu hoặc hỏng; không thể tiếp tục an toàn.');
  }
  validateStageSize(job.stageSize);
  if(job.maxStageSize!==undefined){validateStageSize(job.maxStageSize);if(job.stageSize>job.maxStageSize)fail('corrupt-job','Kích thước phần vượt mức đã xác nhận.');}
  let cursor=0,success=0,failure=0;
  for(const [i,p] of job.parts.entries()){
    if(!p||p.index!==i+1||p.start!==cursor||!int(p.end,p.start+1)||p.end>job.total||
      p.total!==p.end-p.start||p.total>LIGHT_MAX_STAGE_SIZE||!int(p.succeeded)||!int(p.failed)||p.cancelled!==0||
      p.succeeded+p.failed!==p.total||!int(p.bytes,1)||p.bytes>storedPartZipBudget(p.total)||
      typeof p.sha256!=='string'||!SHA.test(p.sha256)||p.filename!==partFilename(p.index)||!int(p.createdAt)){
      return fail('corrupt-job','Danh sách phần đã lưu không còn liên tục hoặc bị hỏng.');
    }
    cursor=p.end;success+=p.succeeded;failure+=p.failed;
  }
  if(cursor!==job.cursor||success!==job.succeeded||failure!==job.failed)return fail('corrupt-job','Con trỏ tiến độ không khớp các phần đã lưu.');
  if(job.lease&&(!job.lease.token||!int(job.lease.expiresAt)||!['web','idb'].includes(job.lease.mode)))return fail('corrupt-job','Khóa tiến độ không hợp lệ.');
  return job;
}
function publicJob(stored:StoredJob):LightJobInfo{
  const {id,snapshotId,label,createdAt,updatedAt,total,cursor,succeeded,failed,stageSize,maxStageSize,state,message,failureCode,parts,lease}=assertJob(stored);
  const rest:LightJobInfo={id,snapshotId,label,createdAt,updatedAt,total,cursor,succeeded,failed,stageSize,maxStageSize,state,message,failureCode,parts};
  // A lease can outlive a crashed tab. The next attempt safely claims a stale stage.
  if(rest.state==='running'&&(!lease||lease.expiresAt<=Date.now()))return {...rest,state:'paused',message:'Đợt trước đã dừng. Có thể tiếp tục phần chưa hoàn tất.'};
  return rest;
}
function partFilename(index:number):string{return 'Hepi-Batch-Phan-'+String(index).padStart(3,'0')+'.zip';}
function liveLease(job:StoredJob,mode:Lease['mode']):boolean{
  if(!job.lease||job.lease.expiresAt<=Date.now())return false;
  // A currently held Web Lock is authoritative. If we acquired it, a previous Web-mode
  // lease can only belong to a terminated/reloaded holder, so reclaim it immediately.
  return !(mode==='web'&&job.lease.mode==='web');
}
function checkPartRecord(p:unknown,job:StoredJob,info:LightPartInfo,verified:boolean,owner?:string):StoredPart{
  const part=p as StoredPart;
  if(!part||part.jobId!==job.id||part.index!==info.index||part.snapshotId!==job.snapshotId||
    part.verified!==verified||typeof part.token!=='string'||(owner!==undefined&&part.token!==owner)||
    !same(part.info,info)||!(part.zip instanceof Blob)||part.zip.size!==info.bytes||part.zip.type!=='application/zip'){
    return fail('corrupt-part','Phần '+info.index+' bị thiếu hoặc không khớp. Không tải và không tiếp tục để tránh mất kết quả.');
  }
  return part;
}

export async function createLightJob<C>(snapshot:LightSnapshot<C>,stageSize:number=LIGHT_DEFAULT_STAGE_SIZE,maxStageSize:number=LIGHT_MAX_STAGE_SIZE):Promise<LightJobInfo>{
  validateStageSize(stageSize);validateStageSize(maxStageSize);if(stageSize>maxStageSize)fail('invalid-stage-size','Kích thước phần vượt tối đa ước tính.');
  const immutable=structuredClone(snapshot);
  validateData(immutable.data);
  const id=token(),snapshotId=await fingerprintLightSnapshot(immutable),now=Date.now(),owner=token();
  const job:StoredJob={version:1,id,snapshotId,label:(immutable.label||immutable.data.sourceName||'Đợt xử lý').slice(0,160),
    createdAt:now,updatedAt:now,total:immutable.data.rows.length,cursor:0,succeeded:0,failed:0,stageSize,maxStageSize,state:'running',parts:[],
    message:'Đang xác minh nguồn đã lưu.',lease:{token:owner,expiresAt:now+LEASE_MS,mode:'idb'}};
  return withDb(async db=>{
    await tx(db,['jobs','snapshots'],'readwrite',async t=>{
      const store=t.objectStore('jobs');
      const current=(await req(store.getAll())).map(assertJob);
      if(current.some(existing=>existing.state!=='complete'))fail('active-job','Đã có một đợt lưu chưa hoàn tất. Hãy tiếp tục hoặc xóa đợt đó trước.');
      await req(t.objectStore('snapshots').add({jobId:id,snapshotId,snapshot:immutable} satisfies StoredSnapshot<C>));
      await req(store.add(job));
    });
    // Re-read immutable snapshot from storage rather than trusting successful write only.
    try{
      const stored=await tx(db,['snapshots'],'readonly',t=>req(t.objectStore('snapshots').get(id))) as StoredSnapshot<C>|undefined;
      if(!stored||stored.snapshotId!==snapshotId||await fingerprintLightSnapshot(stored.snapshot)!==snapshotId)fail('snapshot-readback','Không xác minh được dữ liệu vừa lưu.');
    }catch(error){
      // Failed readback means this new, unprocessed job cannot be used.
      try{await tx(db,['jobs','snapshots'],'readwrite',async t=>{
        const current=await ownedJob(t,id,owner);
        if(current.cursor===0){await req(t.objectStore('jobs').delete(id));await req(t.objectStore('snapshots').delete(id));}
      });}catch{/* caller is notified */}
      throw error;
    }
    const verified=await tx(db,['jobs'],'readwrite',async t=>{
      const current=await ownedJob(t,id,owner);
      const next:StoredJob={...current,state:'ready',message:undefined,lease:undefined,updatedAt:Date.now()};
      await req(t.objectStore('jobs').put(next));return next;
    });
    return publicJob(verified);
  });
}

export async function listLightJobs():Promise<LightJobInfo[]>{
  return withDb(async db=>{
    // Deliberately queries ONLY the small job metadata store, never snapshots or ZIP blobs.
    const records=await tx(db,['jobs'],'readonly',t=>req(t.objectStore('jobs').getAll()));
    return records.map(assertJob).sort((a,b)=>b.updatedAt-a.updatedAt).map(publicJob);
  });
}
export async function getLightJob(jobId:string):Promise<LightJobInfo>{
  return withDb(async db=>publicJob(assertJob(await tx(db,['jobs'],'readonly',t=>req(t.objectStore('jobs').get(jobId))))));
}
async function claim(db:IDBDatabase,jobId:string,mode:Lease['mode']):Promise<{job:StoredJob;owner:string|null}>{
  return tx(db,['jobs','parts'],'readwrite',async t=>{
    const jobs=t.objectStore('jobs'),parts=t.objectStore('parts');
    const job=assertJob(await req(jobs.get(jobId)));
    if(job.state==='complete')return {job,owner:null};
    if(liveLease(job,mode))return busy();
    const nextIndex=job.parts.length+1;
    // An interrupted pending write is not visible and is replaced only for the exact next index.
    const orphan=await req(parts.get([job.id,nextIndex])) as StoredPart|undefined;
    if(orphan){
      if(orphan.verified)fail('corrupt-part','Phần đã xác minh không khớp con trỏ. Dừng để bảo vệ kết quả.');
      await req(parts.delete([job.id,nextIndex]));
    }
    const owner=token(),next:StoredJob={...job,state:'running',message:undefined,failureCode:undefined,updatedAt:Date.now(),lease:{token:owner,expiresAt:Date.now()+LEASE_MS,mode}};
    await req(jobs.put(next));return {job:next,owner};
  });
}
async function ownedJob(t:IDBTransaction,jobId:string,owner:string):Promise<StoredJob>{
  const job=assertJob(await req(t.objectStore('jobs').get(jobId)));
  if(job.lease?.token!==owner||job.state!=='running')fail('stale-job','Đợt đã được tiếp tục ở cửa sổ khác; kết quả hiện tại không được ghi đè.');
  return job;
}
async function renew(db:IDBDatabase,jobId:string,owner:string):Promise<void>{
  await tx(db,['jobs'],'readwrite',async t=>{
    const job=await ownedJob(t,jobId,owner);
    await req(t.objectStore('jobs').put({...job,lease:{...job.lease!,expiresAt:Date.now()+LEASE_MS}}));
  });
}
async function verifySnapshot<C>(db:IDBDatabase,job:StoredJob):Promise<LightSnapshot<C>>{
  const stored=await tx(db,['snapshots'],'readonly',t=>req(t.objectStore('snapshots').get(job.id))) as StoredSnapshot<C>|undefined;
  if(!stored||stored.jobId!==job.id||stored.snapshotId!==job.snapshotId||stored.snapshot?.data?.rows?.length!==job.total||
    await fingerprintLightSnapshot(stored.snapshot)!==job.snapshotId){
    return fail('snapshot-mismatch','Dữ liệu hoặc mẫu của đợt đã thay đổi; không dùng lại các phần cũ.');
  }
  return stored.snapshot;
}
function verifiedCache(job:StoredJob):Map<number,string>{
  let cached=verifiedStages.get(job.id);
  if(!cached||cached.snapshotId!==job.snapshotId){cached={snapshotId:job.snapshotId,parts:new Map()};verifiedStages.set(job.id,cached);}
  return cached.parts;
}
async function verifyCommittedIndex(db:IDBDatabase,job:StoredJob,signal?:AbortSignal):Promise<void>{
  const cached=verifiedCache(job);
  // Check each committed ZIP handle/metadata individually; never gather output blobs in an array.
  await tx(db,['parts'],'readonly',async t=>{
    for(const info of job.parts)checkPartRecord(await req(t.objectStore('parts').get([job.id,info.index])),job,info,true);
  });
  // A fresh browser session re-verifies prior blobs sequentially before resuming. Within a
  // running session immutable parts are cached; any download independently hashes its own blob.
  for(const info of job.parts){
    abortIfNeeded(signal);
    if(cached.get(info.index)===info.sha256)continue;
    const part=checkPartRecord(await tx(db,['parts'],'readonly',t=>req(t.objectStore('parts').get([job.id,info.index]))),job,info,true);
    if(await hashBytes(await part.zip.arrayBuffer())!==info.sha256){
      cached.delete(info.index);
      fail('hash-mismatch','Phần '+info.index+' đã hỏng. Dừng trước khi ghi phần tiếp theo.');
    }
    cached.set(info.index,info.sha256);
  }
}
function validateReport(report:BatchReport,rows:DataRow[]):void{
  if(!report||report.total!==rows.length||!Array.isArray(report.results)||report.results.length!==rows.length||
    report.results.some((r,i)=>r.id!==rows[i]!.id)){
    fail('wrong-stage','Kết quả xử lý không khớp danh sách hồ sơ của phần. Không lưu kết quả.');
  }
  if(report.aborted||report.cancelled>0||report.results.some(r=>r.status==='cancelled'))throw new DOMException('Đã dừng. Phần chưa xác minh sẽ được làm lại.','AbortError');
  if(report.results.some(r=>r.status==='failed'&&r.error?.includes('vượt giới hạn bộ nhớ'))){
    fail('part-budget',rows.length===1?'Một hồ sơ vượt bộ nhớ giới hạn. Giảm mẫu hoặc tệp đính kèm, hoặc chọn chỉ xuất EML rồi tạo dự án mới.':'Phần này vượt bộ nhớ giới hạn. Hãy giảm số hồ sơ mỗi phần và thử lại.');
  }
}
async function writePending(db:IDBDatabase,job:StoredJob,owner:string,info:LightPartInfo,zip:Blob):Promise<void>{
  await tx(db,['jobs','parts'],'readwrite',async t=>{
    const current=await ownedJob(t,job.id,owner);
    if(current.cursor!==info.start||current.parts.length+1!==info.index||current.snapshotId!==job.snapshotId)fail('stale-job','Con trỏ đợt đã thay đổi.');
    await req(t.objectStore('parts').add({jobId:job.id,index:info.index,snapshotId:job.snapshotId,token:owner,verified:false,info,zip} satisfies StoredPart));
  });
}
async function verifyPending(db:IDBDatabase,job:StoredJob,owner:string,info:LightPartInfo):Promise<void>{
  const stored=await tx(db,['parts'],'readonly',t=>req(t.objectStore('parts').get([job.id,info.index])));
  const part=checkPartRecord(stored,job,info,false,owner);
  if(await hashBytes(await part.zip.arrayBuffer())!==info.sha256)fail('hash-mismatch','Tệp ZIP vừa lưu không vượt qua kiểm tra SHA-256.');
}
async function commit(db:IDBDatabase,job:StoredJob,owner:string,info:LightPartInfo,signal?:AbortSignal):Promise<StoredJob>{
  return tx(db,['jobs','parts'],'readwrite',async t=>{
    abortIfNeeded(signal);
    const current=await ownedJob(t,job.id,owner);
    if(current.cursor!==info.start||current.parts.length+1!==info.index||current.snapshotId!==job.snapshotId)fail('stale-job','Con trỏ đợt đã thay đổi.');
    const store=t.objectStore('parts');
    const part=checkPartRecord(await req(store.get([job.id,info.index])),current,info,false,owner);
    abortIfNeeded(signal);
    // Only here, after previous committed-storage readback succeeds, advance the contiguous cursor.
    // The verified-part flag and job metadata update are one atomic IDB transaction.
    const complete=info.end===current.total;
    const next:StoredJob={...current,cursor:info.end,succeeded:current.succeeded+info.succeeded,failed:current.failed+info.failed,
      parts:[...current.parts,info],state:complete?'complete':'ready',lease:undefined,message:undefined,updatedAt:Date.now()};
    await req(store.put({...part,verified:true}));
    await req(t.objectStore('jobs').put(next));
    return next;
  },signal);
}
async function finishError(db:IDBDatabase,job:StoredJob,owner:string,error:unknown,signal?:AbortSignal):Promise<StoredJob>{
  return tx(db,['jobs','parts'],'readwrite',async t=>{
    const current=await ownedJob(t,job.id,owner);
    const index=current.parts.length+1,part=await req(t.objectStore('parts').get([job.id,index])) as StoredPart|undefined;
    if(part&&!part.verified&&part.token===owner)await req(t.objectStore('parts').delete([job.id,index]));
    const paused=signal?.aborted||(error instanceof DOMException&&error.name==='AbortError');
    const next:StoredJob={...current,state:paused?'paused':'error',lease:undefined,updatedAt:Date.now(),
      failureCode:paused?undefined:failureCode(error),
      message:paused?'Đã dừng. Các phần đã xác minh được giữ nguyên; phần chưa xong sẽ tạo lại.':explanation(error)};
    await req(t.objectStore('jobs').put(next));return next;
  });
}

/** Runs EXACTLY ONE next part. The caller may explicitly loop while state is 'ready'.
 * A runner receives a copy of the original frozen config and only this part's rows in data.rows.
 * Failed non-cancelled records remain explicit in the part ZIP/manifest. A cancelled or
 * memory-exhausted stage does not advance the cursor and can be retried with a smaller size.
 */
export async function runNextPart<C>(jobId:string,runner:LightRunner<C>,signal?:AbortSignal,allowLargeDesktopSingle=false):Promise<LightJobInfo>{
  return withJobLock(jobId,mode=>withDb(async db=>{
    const {job,owner}=await claim(db,jobId,mode);
    if(!owner)return publicJob(job);
    // An IDB lease is renewed independently of processing; the final commit checks owner token.
    const heartbeat=setInterval(()=>{void renew(db,jobId,owner).catch(()=>{/* commit fails closed if lease was lost */});},HEARTBEAT_MS);
    try{
      abortIfNeeded(signal);
      await verifyCommittedIndex(db,job,signal);
      let stored:LightSnapshot<C>|undefined=await verifySnapshot<C>(db,job);
      abortIfNeeded(signal);
      const start=job.cursor,end=Math.min(job.total,start+job.stageSize),rows=stored.data.rows.slice(start,end);
      let partSnapshot:LightSnapshot<C>|undefined={...stored,data:{...stored.data,rows}};
      stored=undefined;
      // The full snapshot remains in storage, while only the current stage enters the runner.
      // Capture expected row IDs separately so a faulty runner cannot mutate the audit reference.
      const expected=rows.map(r=>({id:r.id,values:{}} satisfies DataRow));
      const cap=stagePayloadBudget(allowLargeDesktopSingle?DESKTOP_BATCH_BYTES:MOBILE_BATCH_BYTES,rows.length);
      let report:BatchReport|undefined=await runner(partSnapshot,rows,signal,cap);
      partSnapshot=undefined;
      abortIfNeeded(signal);
      validateReport(report,expected);
      const counts={total:report.total,succeeded:report.succeeded,failed:report.failed,cancelled:report.cancelled};
      let bytes:Uint8Array|undefined=packageBatch(report,cap);
      report=undefined; // release row artifacts before IDB readback where possible
      abortIfNeeded(signal);
      if(bytes.byteLength>cap+2*MIB)fail('part-budget',rows.length===1?'ZIP của một hồ sơ vượt giới hạn. Giảm mẫu hoặc tệp đính kèm, rồi tạo dự án mới.':'ZIP vượt giới hạn lưu mỗi phần. Hãy giảm số hồ sơ mỗi phần.');
      const index=job.parts.length+1;
      const info:LightPartInfo={index,start,end,...counts,bytes:bytes.byteLength,sha256:await hashBytes(bytes),filename:partFilename(index),createdAt:Date.now()};
      let blob:Blob|undefined=new Blob([bytes.buffer instanceof ArrayBuffer?new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength):Uint8Array.from(bytes)],{type:'application/zip'});
      bytes=undefined;
      await writePending(db,job,owner,info,blob);
      blob=undefined;
      abortIfNeeded(signal);
      await verifyPending(db,job,owner,info);
      abortIfNeeded(signal);
      const committed=await commit(db,job,owner,info,signal);
      verifiedCache(committed).set(info.index,info.sha256);
      return publicJob(committed);
    }catch(error){
      // Quota and cancellation are recoverable: previous verified parts stay untouched.
      return publicJob(await finishError(db,job,owner,error,signal));
    }finally{clearInterval(heartbeat);}
  }));
}

/** Individual part download: compare verified metadata, length and fresh SHA-256 before exposing bytes. */
export async function readLightPart(jobId:string,index:number):Promise<Blob>{
  if(!int(index,1))fail('invalid-part','Số phần không hợp lệ.');
  return withDb(async db=>{
    const part=await tx(db,['jobs','parts'],'readonly',async t=>{
      const job=assertJob(await req(t.objectStore('jobs').get(jobId)));
      const info=job.parts[index-1];
      if(!info||info.index!==index)fail('invalid-part','Phần này chưa được xác minh và lưu.');
      return checkPartRecord(await req(t.objectStore('parts').get([jobId,index])),job,info,true);
    });
    if(await hashBytes(await part.zip.arrayBuffer())!==part.info.sha256){
      verifiedStages.get(jobId)?.parts.delete(index);
      fail('hash-mismatch','Tệp ZIP đã thay đổi hoặc bị hỏng. Không tải tệp này.');
    }
    return part.zip;
  });
}
export async function setLightStageSize(jobId:string,stageSize:number):Promise<LightJobInfo>{
  validateStageSize(stageSize);
  return withJobLock(jobId,mode=>withDb(db=>tx(db,['jobs'],'readwrite',async t=>{
    const job=assertJob(await req(t.objectStore('jobs').get(jobId)));
    if(liveLease(job,mode))return busy();
    if(job.state==='complete')return publicJob(job);
    if(stageSize>(job.maxStageSize??LIGHT_MAX_STAGE_SIZE))fail('invalid-stage-size','Kích thước phần vượt tối đa ước tính đã xác nhận.');
    const next:StoredJob={...job,stageSize,lease:undefined,state:'ready',message:undefined,failureCode:undefined,updatedAt:Date.now()};
    await req(t.objectStore('jobs').put(next));return publicJob(next);
  })));
}
/** Only call after the user explicitly chooses to delete this job and its local source/parts. */
export async function deleteLightJob(jobId:string):Promise<void>{
  return withJobLock(jobId,mode=>withDb(db=>tx(db,['jobs','snapshots','parts'],'readwrite',async t=>{
    const jobs=t.objectStore('jobs');
    const job=assertJob(await req(jobs.get(jobId)));
    if(liveLease(job,mode))return busy();
    const parts=t.objectStore('parts');
    // Key-only query: no ZIP bytes loaded even for a very large job.
    const keys=await req(parts.index('byJob').getAllKeys(jobId));
    for(const key of keys)await req(parts.delete(key));
    await req(t.objectStore('snapshots').delete(jobId));await req(jobs.delete(jobId));
    verifiedStages.delete(jobId);
  })));
}
