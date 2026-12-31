import type { MultiConfig } from './multi-job';
import {copySaved,writeSaved} from './saved-library';
export type MultiPreset={name:string;config:MultiConfig;savedAt:number};
async function openDb():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open('hepi-batch-multi-presets',1);r.onupgradeneeded=()=>r.result.createObjectStore('presets',{keyPath:'name'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('Đóng tab khác đang dùng thư viện.'))})}
export async function listMultiPresets():Promise<MultiPreset[]>{const db=await openDb();try{return await new Promise((resolve,reject)=>{const r=db.transaction('presets').objectStore('presets').getAll();r.onsuccess=()=>resolve((r.result as MultiPreset[]).sort((a,b)=>b.savedAt-a.savedAt));r.onerror=()=>reject(r.error)})}finally{db.close()}}
export async function writeMultiPreset(name:string,config:MultiConfig,replace=false){const db=await openDb();try{await writeSaved(db,'presets',name,config,replace)}finally{db.close()}}
export async function copyMultiPreset(from:string,to:string,rename=false){const db=await openDb();try{await copySaved<MultiConfig>(db,'presets',from,to,rename)}finally{db.close()}}
export async function deleteMultiPreset(name:string){const db=await openDb();try{await new Promise<void>((resolve,reject)=>{const t=db.transaction('presets','readwrite');t.objectStore('presets').delete(name);t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error)})}finally{db.close()}}
