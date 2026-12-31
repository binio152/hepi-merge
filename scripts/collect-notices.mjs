import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const lock=JSON.parse(await readFile('package-lock.json','utf8')),sections=new Map,metadata=[];
for(const [path,pkg] of Object.entries(lock.packages)) {
 if(!path||pkg.dev||!path.startsWith('node_modules/'))continue;
 const name=path.split('node_modules/').pop(),nameVersion=name+'@'+pkg.version;
 const filenames=(await readdir(path).catch(()=>[])).filter(n=>/^(licen[cs]e|notice|copying|copyright)([._-]|$)/i.test(n));
 metadata.push(nameVersion+' — '+(pkg.license||'see package'));
 for(const f of filenames) {
  const content=await readFile(join(path,f),'utf8').catch(()=>'');
  if(!content||content.length>300000)continue;
  const sha=createHash('sha256').update(content).digest('hex');const section=sections.get(sha)||{files:[],content};
  section.files.push(nameVersion+'/'+f);sections.set(sha,section);
 }
}
const ofl=await readFile('src/pdf/assets/NotoSans-LICENSE.txt','utf8');
let output='HEPI MERGE — THIRD PARTY NOTICES\n\nLicenses of installed production dependencies. Original third-party copyrights and terms apply.\n'+metadata.sort().join('\n')+'\n\nNoto Sans font\n'+ofl+'\n';
for(const section of sections.values())output+='\n--------------------------------------\n'+section.files.join(', ')+'\n\n'+section.content+'\n';
await writeFile('THIRD_PARTY_NOTICES.txt',output);
await writeFile('public/third-party-notices.txt',output);
console.log('Notices: '+metadata.length+' packages / '+sections.size+' text sections');
