import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {openSavedDatabase,writeSaved,copySaved,matchingName,safeSavedName} from '../src/saved-library';
const store='templates';
async function read(db:IDBDatabase,name:string){return new Promise<any>((res,rej)=>{const r=db.transaction(store).objectStore(store).get(name);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)})}
test('V2.2 preserves names and content on collisions, copy and atomic rename',async()=>{
 const db=await openSavedDatabase('hepi-v22-test',store);
 try{
  const cfg={kind:'pdf',bytes:new Uint8Array([1,2,3]),bindings:[{column:'Name'}]};
  await writeSaved(db,store,'Mẫu A',cfg);await writeSaved(db,store,'Mẫu B',{kind:'docx'});
  await assert.rejects(writeSaved(db,store,'Mẫu A',{kind:'docx'}),/tồn tại/);
  assert.deepEqual((await read(db,'Mẫu A')).config,cfg);
  await assert.rejects(copySaved(db,store,'Mẫu A','Mẫu B',true),/tồn tại/);
  assert.deepEqual((await read(db,'Mẫu A')).config,cfg);assert.equal((await read(db,'Mẫu B')).config.kind,'docx');
  await copySaved(db,store,'Mẫu A','Mẫu C');await copySaved(db,store,'Mẫu C','Mẫu D',true);
  assert.equal(await read(db,'Mẫu C'),undefined);assert.deepEqual((await read(db,'Mẫu D')).config,cfg);
  await assert.rejects(copySaved(db,store,'Mẫu C','Mẫu E'),/không còn/);
  await writeSaved(db,store,'Mẫu D',{kind:'docx'},true);assert.deepEqual((await read(db,'Mẫu A')).config,cfg);
 }finally{db.close()}
});
test('V2.2 search handles Vietnamese NFC, trimmed query and empty input',()=>{
 assert.equal(matchingName('Mẫu thử','MẪU'),true);assert.equal(matchingName('Mẫu thử','  thử '),true);assert.equal(matchingName('Mẫu thử',''),true);assert.equal(matchingName('Mẫu thử','Khác'),false);
 assert.equal(safeSavedName(' A '),'A');assert.throws(()=>safeSavedName(' '));assert.throws(()=>safeSavedName('a'.repeat(101)));
});
