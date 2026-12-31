import {unzipSync,strFromU8} from 'fflate';
import type {DataRow,DataSet,FieldBinding} from '../src/contracts';
import {createBlankPdfTemplate,pdfPlugins,type PdfTemplate} from '../src/pdf/engine';
import {runPdfJob} from '../src/job';
import {createLightJob,listLightJobs,readLightPart,runNextPart,deleteLightJob,type LightSnapshot} from '../src/light-job';
type Config={template:PdfTemplate;bindings:FieldBinding[]};
const out=document.getElementById('result')!;
function ok(value:unknown,message:string):asserts value{if(!value)throw new Error(message);}
const rows:DataRow[]=['Nguyễn Văn An','Trần Thị Bình','Lê Minh Châu'].map((name,i)=>({id:'test-'+i,values:{Name:name}}));
const data:DataSet={columns:['Name'],rows,sourceName:'Synthetic.csv',sheetName:'Sheet1',warnings:[]};
const template=createBlankPdfTemplate();
template.schemas[0]!.push({...pdfPlugins.Text.propPanel.defaultSchema,name:'Name',position:{x:15,y:20},width:120,height:16,required:true});
const snapshot:LightSnapshot<Config>={label:'IDB browser synthetic',data,config:{template,bindings:[{fieldId:'Name',column:'Name'}]}};
const runner=(s:LightSnapshot<Config>,stage:DataRow[],signal?:AbortSignal)=>{
  ok(s.data.rows.map(r=>r.id).join(',')===stage.map(r=>r.id).join(','),'Runner got wrong stage.');
  return runPdfJob({data:s.data,template:s.config.template,bindings:s.config.bindings,signal});
};
async function readReport(jobId:string,index:number){
  const zip=unzipSync(new Uint8Array(await (await readLightPart(jobId,index)).arrayBuffer()));
  const manifest=JSON.parse(strFromU8(zip['report.json']!));
  for(const name of Object.keys(zip).filter(key=>key.endsWith('.pdf')))ok(strFromU8(zip[name]!.slice(0,5))==='%PDF-','Invalid PDF signature.');
  return {ids:manifest.entries.map((r:{id:string})=>r.id),pdfCount:Object.keys(zip).filter(k=>k.endsWith('.pdf')).length};
}
async function main(){
  const phase=new URLSearchParams(location.search).get('phase')||'first';
  if(phase==='first'){
    ok(!!navigator.locks,'Web Locks unavailable.');
    const initial=await createLightJob(snapshot,2);
    sessionStorage.setItem('light-test-job',initial.id);
    let start!:()=>void,release!:()=>void;
    const entry=new Promise<void>(r=>start=r),gate=new Promise<void>(r=>release=r);
    const active=runNextPart<Config>(initial.id,async(s,stage,signal)=>{start();await gate;return runner(s,stage,signal);});
    await entry;
    let blocked=false;
    try{await runNextPart<Config>(initial.id,runner);}catch(e){blocked=String(e).includes('cửa sổ khác');}
    release();
    ok(blocked,'Concurrent writer was not blocked.');
    const first=await active;
    ok(first.cursor===2&&first.state==='ready','First verified cursor wrong.');
    const firstReport=await readReport(initial.id,1);
    ok(firstReport.ids.join(',')==='test-0,test-1'&&firstReport.pdfCount===2,'First archive mismatch.');
    const abort=new AbortController();abort.abort();const paused=await runNextPart<Config>(initial.id,runner,abort.signal);
    ok(paused.cursor===2&&paused.state==='paused','Pause advanced an uncommitted stage.');
    out.dataset.status='passed';out.textContent=JSON.stringify({phase,blocked,cursor:paused.cursor,firstReport,jobId:initial.id});
  }else{
    const id=sessionStorage.getItem('light-test-job');ok(id,'Job ID missing after reload.');
    const jobs=await listLightJobs();ok(jobs.length===1&&jobs[0]?.id===id&&jobs[0]?.cursor===2&&jobs[0]?.state==='paused','Saved job not found after reload.');
    const finished=await runNextPart<Config>(id,runner);
    ok(finished.state==='complete'&&finished.cursor===3&&finished.succeeded===3,'Resumed cursor not complete.');
    const a=await readReport(id,1),b=await readReport(id,2);
    ok(a.ids.join(',')==='test-0,test-1'&&b.ids.join(',')==='test-2'&&a.pdfCount===2&&b.pdfCount===1,'Resumed archive mismatch.');
    await deleteLightJob(id);
    ok((await listLightJobs()).length===0,'Local job deletion failed.');
    out.dataset.status='passed';out.textContent=JSON.stringify({phase,cursor:finished.cursor,parts:finished.parts.length,first:a,second:b,deleted:true});
  }
}
void main().catch(error=>{out.dataset.status='error';out.textContent=error instanceof Error?error.stack||error.message:String(error);});
