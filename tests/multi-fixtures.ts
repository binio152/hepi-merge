import {readFileSync} from 'node:fs';
import {zipSync,strToU8} from 'fflate';
import {PDFDocument} from '@pdfme/pdf-lib';
import {readDocxTemplate} from '../src/docx';
import {createPdfTemplate,addPdfField} from '../src/pdf/engine';
import type {MultiOptions} from '../src/multi-job';
const fontBytes=new Uint8Array(readFileSync(new URL('../src/pdf/assets/NotoSans-Regular.ttf',import.meta.url)));
export const source=zipSync({
 '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
 '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
 'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>WORD {Name}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'),
});
export const file=(filename:string,content:string)=>({filename,mimeType:'text/plain',bytes:strToU8(content)});
export async function fixture(count=3):Promise<MultiOptions>{
 const raw=await PDFDocument.create();const page=raw.addPage([420,280]);page.drawText('PDF',{x:10,y:260,size:12});
 const pdf=await addPdfField(await createPdfTemplate(await raw.save()),'text');pdf.schemas[0][0]={...pdf.schemas[0][0],name:'Name',required:true,width:120,height:10,position:{x:10,y:18}};
 const docx=await readDocxTemplate(source);
 const rows=Array.from({length:count},(_,i)=>({id:'row'+i,values:{Name:['Nguyễn An','Trần Bình','Lê Cúc'][i%3]+' '+i,Email:'mail'+i+'@example.invalid',Group:i%2?'B':'A',Folder:i%2?'hồ sơ':'HỒ SƠ'}}));
 return{fontBytes,data:{rows,columns:['Name','Email','Group','Folder'],sourceName:'synthetic.csv',sheetName:'data',warnings:[]},config:{
  routeColumn:'Group',filenameColumn:'Folder',commonFiles:[file('Chung.txt','CHUNG')],email:{recipientColumn:'Email',subjectTemplate:'Hồ sơ {Name}',bodyTemplate:'Kính gửi {Name}'},
  templates:[
   {id:'pdf',name:'PDF A',kind:'pdf',template:pdf,match:'A',fallback:false,bindings:[{fieldId:'Name',column:'Name'}],files:[]},
   {id:'docx',name:'DOCX B',kind:'docx',template:docx,sourceBytes:source,fields:docx.fields,match:'B',fallback:false,bindings:docx.fields.map(f=>({fieldId:f.id,column:'Name'})),mail:{subject:'Nhóm B {Name}',body:'Riêng nhóm {Group}'},files:[file('Nhóm.txt','B')]},
  ],
 }};
}
