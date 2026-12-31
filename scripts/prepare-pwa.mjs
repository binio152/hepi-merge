import {readdir,readFile,writeFile} from 'node:fs/promises';
import {join,relative,sep} from 'node:path';
import {createHash} from 'node:crypto';
const dir='dist';
async function walk(p){const out=[];for(const item of await readdir(p,{withFileTypes:true})){const path=join(p,item.name);if(item.isDirectory())out.push(...await walk(path));else if(item.isFile()&&item.name!=='sw.js'&&!item.name.endsWith('.map'))out.push(path)}return out;}
const files=(await walk(dir)).sort(),hash=createHash('sha256');
for(const f of files){hash.update(f);hash.update(await readFile(f))}
const urls=files.map(f=>'/'+relative(dir,f).split(sep).map(encodeURIComponent).join('/'));
const prefix='hepi-batch-static-',name=prefix+hash.digest('hex').slice(0,16);
const js=`// Generated at build from the exact static asset manifest. No user data cached.
const CACHE=${JSON.stringify(name)},PREFIX=${JSON.stringify(prefix)},FILES=${JSON.stringify(urls)},PATHS=new Set(FILES);
self.addEventListener('install', event => event.waitUntil((async()=>{const cache=await caches.open(CACHE);try{for(let i=0;i<FILES.length;i+=3)await cache.addAll(FILES.slice(i,i+3).map(url=>new Request(url,{cache:'reload'})));}catch(e){await caches.delete(CACHE);throw e}})()));
// Do not force an update over an active document job.
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);await self.clients.claim()})()));
self.addEventListener('fetch',event=>{
 const request=event.request, url=new URL(request.url);
 if(request.method!=='GET'||url.origin!==self.location.origin)return;
 if(request.mode==='navigate'&&(url.pathname==='/'||url.pathname==='/index.html')){
   // Serve one consistent build while this worker controls the page; new worker activates after active tabs close.
   event.respondWith((async()=>{const cache=await caches.open(CACHE);return (await cache.match('/index.html'))||fetch(request)})());return;
 }
 if(PATHS.has(url.pathname)&&!url.search){
   event.respondWith((async()=>{const cache=await caches.open(CACHE);return (await cache.match(url.pathname))||fetch(request)})());
 }
});
`;
await writeFile(join(dir,'sw.js'),js);
console.log('PWA: '+urls.length+' static files, version '+name);
