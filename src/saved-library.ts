export type SavedRecord<T>={name:string;config:T;savedAt:number};
export function matchingName(value:string,query:string){return value.normalize('NFC').toLocaleLowerCase('vi').includes(query.trim().normalize('NFC').toLocaleLowerCase('vi'))}
export function safeSavedName(value:string){const name=value.trim();if(!name||name.length>100)throw new Error('Tên mẫu phải có từ 1 đến 100 ký tự.');return name}
export function openSavedDatabase(database:string,store:string):Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const r=indexedDB.open(database,1);r.onupgradeneeded=()=>r.result.createObjectStore(store,{keyPath:'name'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error||new Error('Không mở được thư viện.'));r.onblocked=()=>reject(new Error('Đóng tab khác đang dùng thư viện.'))})}
export function writeSaved<T>(db:IDBDatabase,store:string,name:string,config:T,replace=false):Promise<void>{
 name=safeSavedName(name);
 return new Promise((resolve,reject)=>{const t=db.transaction(store,'readwrite'),s=t.objectStore(store);const record={name,config,savedAt:Date.now()} satisfies SavedRecord<T>;replace?s.put(record):s.add(record);t.oncomplete=()=>resolve();t.onabort=()=>reject(t.error?.name==='ConstraintError'?new Error('Tên này đã tồn tại. Hãy dùng tên khác.'):t.error||new Error('Không lưu được mẫu.'))})
}
// Add destination first: a collision aborts the full transaction, retaining the original.
export function copySaved<T>(db:IDBDatabase,store:string,from:string,to:string,rename=false):Promise<void>{
 to=safeSavedName(to);if(from===to)return Promise.reject(new Error('Hãy dùng tên khác.'));
 return new Promise((resolve,reject)=>{const t=db.transaction(store,'readwrite'),s=t.objectStore(store),r=s.get(from);let missing=false;r.onsuccess=()=>{const old=r.result as SavedRecord<T>|undefined;if(!old){missing=true;t.abort();return}const put=s.add({...old,name:to,savedAt:Date.now()});if(rename)put.onsuccess=()=>{s.delete(from)}};t.oncomplete=()=>resolve();t.onabort=()=>reject(missing?new Error('Mẫu nguồn không còn tồn tại.'):t.error?.name==='ConstraintError'?new Error('Tên này đã tồn tại. Hãy dùng tên khác.'):t.error||new Error('Không cập nhật được mẫu.'))})
}
