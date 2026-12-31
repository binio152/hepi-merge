import {MultiValidationError,runMultiJob,type MultiOptions} from './multi-job';
import type {BatchReport} from './batch';
import type {MultiWorkerRequest,MultiWorkerResponse} from './multi-worker-types';
/** Local worker; no server processing. Only transferable output buffers returned. */
export function runMultiJobInWorker(options:MultiOptions):Promise<BatchReport>{
 if(options.signal?.aborted)return Promise.reject(new DOMException('Đã dừng thao tác.','AbortError'));
 if(typeof Worker==='undefined')return runMultiJob(options);
 return new Promise((resolve,reject)=>{
  let worker:Worker;try{worker=new Worker(new URL('./multi.worker.ts',import.meta.url),{type:'module'})}catch(e){reject(e);return}
  const{signal,onProgress,...payload}=options;let finished=false;
  const cleanup=()=>{if(finished)return false;finished=true;signal?.removeEventListener('abort',cancel);worker.terminate();return true};
  const fail=(e:unknown)=>{if(cleanup())reject(e)};
  const cancel=()=>{try{worker.postMessage({kind:'abort'}satisfies MultiWorkerRequest)}catch(e){fail(e)}};
  worker.onmessage=(e:MessageEvent<MultiWorkerResponse>)=>{const m=e.data;if(m.kind==='progress'){try{onProgress?.(m.progress)}catch(e){fail(e)}}else if(m.kind==='done'){if(cleanup())resolve(m.report)}else fail(m.issues?new MultiValidationError(m.issues):m.name==='AbortError'?new DOMException(m.message,'AbortError'):new Error(m.message))};
  worker.onerror=e=>fail(new Error(e.message||'Không chạy được trình xử lý nhiều mẫu.'));
  worker.onmessageerror=()=>fail(new Error('Không đọc được phản hồi trình xử lý nhiều mẫu.'));
  signal?.addEventListener('abort',cancel,{once:true});
  try{worker.postMessage({kind:'start',options:payload}satisfies MultiWorkerRequest);if(signal?.aborted)cancel()}catch(e){fail(e)}
 })
}
