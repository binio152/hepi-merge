import {runOwnedMultiWorkerJob,MultiValidationError} from './multi-job';
import type {MultiWorkerRequest,MultiWorkerResponse} from './multi-worker-types';
type Scope={addEventListener(type:'message',listener:(e:MessageEvent<MultiWorkerRequest>)=>void):void;postMessage(message:MultiWorkerResponse,transfer?:Transferable[]):void};
const scope=globalThis as unknown as Scope;let controller:AbortController|undefined,started=false;
scope.addEventListener('message',e=>{const m=e.data;if(m.kind==='abort'){controller?.abort();return}if(started)return;started=true;controller=new AbortController();
 void runOwnedMultiWorkerJob({...m.options,signal:controller.signal,onProgress:progress=>scope.postMessage({kind:'progress',progress})}).then(report=>{
  const buffers=new Set<ArrayBuffer>();for(const row of report.results)for(const file of [...row.documents,...(row.eml?[row.eml]:[])])if(file.bytes.buffer instanceof ArrayBuffer)buffers.add(file.bytes.buffer);
  scope.postMessage({kind:'done',report},[...buffers]);
 }).catch(e=>scope.postMessage({kind:'error',message:e instanceof Error?e.message:String(e),name:e?.name,issues:e instanceof MultiValidationError?e.issues:undefined}));
});
