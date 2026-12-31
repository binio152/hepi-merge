import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,unzipSync} from 'fflate';
import {readDocxTemplate,markDocxRange,generateDocx,createDocxGenerator,DocxError} from '../src/docx/index.ts';
const enc=new TextEncoder();
const dec=(bytes:Uint8Array)=>new TextDecoder().decode(bytes);
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const prefix=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const packageRels='http://schemas.openxmlformats.org/package/2006/relationships';
const officeRels='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const defaultBody=`<w:p><w:r><w:t xml:space="preserve">Họ tên: </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>....</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>....</w:t></w:r><w:r><w:t xml:space="preserve">; Mã: </w:t></w:r><w:r><w:rPr><w:color w:val="004488"/></w:rPr><w:t>........</w:t></w:r><w:r><w:t>!</w:t></w:r></w:p>
<w:p><w:r><w:t>Địa chỉ: ........</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t xml:space="preserve">Mã NV: </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>{ma_</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>nv}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>{{phong_ban}}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>{ma_nv}</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Giữ nguyên &amp; &lt;không đổi&gt;</w:t></w:r></w:p>`;

function makeDocx(body=defaultBody,extra:Record<string,Uint8Array>={}) {
  return zipSync({
    '[Content_Types].xml':enc.encode(prefix+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>`),
    '_rels/.rels':enc.encode(prefix+`<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${officeRels}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml':enc.encode(prefix+`<w:document xmlns:w="${w}" xmlns:r="${officeRels}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr></w:body></w:document>`),
    'word/_rels/document.xml.rels':enc.encode(prefix+`<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${officeRels}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${officeRels}/header" Target="header1.xml"/></Relationships>`),
    'word/styles.xml':enc.encode(prefix+`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`),
    'word/header1.xml':enc.encode(prefix+`<w:hdr xmlns:w="${w}"><w:p><w:r><w:t>Đơn vị: {don_vi}</w:t></w:r></w:p></w:hdr>`),
    ...extra,
  });
}

test('auto placeholders in split runs, table cells, header; same name remains distinct location',async()=>{
  const bytes=makeDocx();
  const template=await readDocxTemplate(bytes);
  assert.match(template.fingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(template.fields.map(f=>f.label),['ma_nv','phong_ban','ma_nv','don_vi']);
  assert.equal(new Set(template.fields.map(f=>f.id)).size,4);
  assert.equal(template.paragraphs.filter(p=>p.table).length,2);
  assert.ok(template.paragraphs[2].table);
  assert.equal(template.fields[0].expectedText,'{ma_nv}');
  assert.equal(template.fields[1].expectedText,'{{phong_ban}}');
  assert.equal(template.paragraphs.find(p=>p.part==='word/header1.xml')?.text,'Đơn vị: {don_vi}');
});

test('manual repeated dots across split runs: exact paragraph and position only; preserve styles and untouched parts',async()=>{
  const bytes=makeDocx();
  const template=await readDocxTemplate(bytes);
  const paragraph=template.paragraphs[0];
  const first=paragraph.text.indexOf('........');
  const second=paragraph.text.lastIndexOf('........');
  const a=markDocxRange(template,paragraph.id,first,first+8,'Họ tên');
  const b=markDocxRange(template,paragraph.id,second,second+8,'Mã');
  const output=await generateDocx(bytes,template,[a,b],{[a.id]:'Nguyễn Văn An',[b.id]:'000123'});
  const parsed=await readDocxTemplate(output);
  assert.equal(parsed.paragraphs[0].text,'Họ tên: Nguyễn Văn An; Mã: 000123!');
  assert.equal(parsed.paragraphs[1].text,'Địa chỉ: ........');
  assert.equal(parsed.paragraphs[5].text,'Giữ nguyên & <không đổi>');
  const src=unzipSync(bytes);
  const dst=unzipSync(output);
  for(const name of Object.keys(src).filter(name=>name!=='word/document.xml')) assert.deepEqual(dst[name],src[name],name);
  const xml=dec(dst['word/document.xml']);
  assert.match(xml,/<w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Nguyễn Văn An<\/w:t>/);
  assert.match(xml,/<w:rPr><w:i\/><\/w:rPr><w:t xml:space="preserve"(?:\/>|><\/w:t>)/);
  assert.match(xml,/<w:rPr><w:color w:val="004488"\/><\/w:rPr><w:t xml:space="preserve">000123<\/w:t>/);
  assert.equal((await readDocxTemplate(bytes)).paragraphs[0].text,paragraph.text);
});

test('manual selection of repeated dots in one run does not replace identical dots elsewhere',async()=>{
  const bytes=makeDocx('<w:p><w:r><w:t>Họ tên: .... ; Mã: ....</w:t></w:r></w:p>');
  const template=await readDocxTemplate(bytes);
  const p=template.paragraphs[0];
  const index=p.text.lastIndexOf('....');
  const field=markDocxRange(template,p.id,index,index+4,'Mã');
  const output=await generateDocx(bytes,template,[field],{[field.id]:'007'});
  assert.equal((await readDocxTemplate(output)).paragraphs[0].text,'Họ tên: .... ; Mã: 007');
});

test('batch reuse: independent row outputs, auto and manual bindings together, no global replace',async()=>{
  const source=makeDocx();
  const template=await readDocxTemplate(source);
  const p=template.paragraphs[0];
  const manual=markDocxRange(template,p.id,p.text.indexOf('........'),p.text.indexOf('........')+8,'Tên');
  const selected=[manual,...template.fields];
  const generate=await createDocxGenerator(source,template,selected);
  const first=generate(Object.fromEntries(selected.map(field=>[field.id,field.kind==='manual'?'An':field.label==='ma_nv'?'0001':field.label==='phong_ban'?'Kế toán':'Hepi'])));
  const second=generate(Object.fromEntries(selected.map(field=>[field.id,field.kind==='manual'?'Bình':field.label==='ma_nv'?'0002':field.label==='phong_ban'?'Nhân sự':'Hepi'])));
  const a=await readDocxTemplate(first), b=await readDocxTemplate(second);
  assert.equal(a.paragraphs[0].text,'Họ tên: An; Mã: ........!');
  assert.equal(b.paragraphs[0].text,'Họ tên: Bình; Mã: ........!');
  assert.equal(a.paragraphs[2].text,'Mã NV: 0001');
  assert.equal(b.paragraphs[2].text,'Mã NV: 0002');
  assert.equal(a.paragraphs[3].text,'Kế toán');
  assert.equal(b.paragraphs[3].text,'Nhân sự');
  assert.equal(a.paragraphs[4].text,'0001');
  assert.equal(b.paragraphs[4].text,'0002');
  assert.equal(a.paragraphs[6].text,'Đơn vị: Hepi');
  assert.equal(b.paragraphs[6].text,'Đơn vị: Hepi');
});

test('multiline and tabs are Word runs; XML control safely escaped; two ranges same original run',async()=>{
  const bytes=makeDocx('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Chỗ A: .... / B: ....!</w:t></w:r></w:p>');
  const template=await readDocxTemplate(bytes);
  const p=template.paragraphs[0];
  const first=p.text.indexOf('....'),second=p.text.lastIndexOf('....');
  const a=markDocxRange(template,p.id,first,first+4,'A');
  const b=markDocxRange(template,p.id,second,second+4,'B');
  const valueA=' <A> & "B" \n Tiếp theo\tDòng ';
  const valueB=' B\r\nD ';
  const output=await generateDocx(bytes,template,[a,b],{[a.id]:valueA,[b.id]:valueB});
  const parsed=await readDocxTemplate(output);
  assert.equal(parsed.paragraphs[0].text,`Chỗ A: ${valueA} / B: ${valueB.replace('\r\n','\n')}!`);
  const xml=dec(unzipSync(output)['word/document.xml']);
  assert.match(xml,/<w:br\/>/);
  assert.match(xml,/<w:tab\/>/);
  assert.match(xml,/&lt;A&gt; &amp; "B"/);
});

test('fail closed: missing data, overlapping selections, tampered field, stale template even when text matches',async()=>{
  const bytes=makeDocx();
  const template=await readDocxTemplate(bytes);
  const p=template.paragraphs[0];
  const index=p.text.indexOf('........');
  const a=markDocxRange(template,p.id,index,index+8,'A');
  const overlapping=markDocxRange(template,p.id,index+1,index+3,'B');
  await assert.rejects(generateDocx(bytes,template,[a],{}),DocxError);
  await assert.rejects(generateDocx(bytes,template,[a,overlapping],{[a.id]:'a',[overlapping.id]:'b'}),DocxError);
  await assert.rejects(generateDocx(bytes,template,[a,a],{[a.id]:'a'}),DocxError);
  await assert.rejects(generateDocx(bytes,template,[{...a,expectedText:'fake'}],{[a.id]:'a'}),DocxError);
  await assert.rejects(generateDocx(bytes,template,[a],{[a.id]:'\u0000'}),DocxError);
  const sameTextNewStyles=makeDocx(defaultBody.replace('<w:i/>','<w:u/>'));
  await assert.rejects(generateDocx(sameTextNewStyles,template,[a],{[a.id]:'a'}),DocxError);
});

test('plain text near tabs, fields and hyperlinks is correctly offset; unsupported selections blocked',async()=>{
  const body='<w:p><w:r><w:t>Họ tên:</w:t><w:tab/><w:t>....</w:t><w:br/><w:t>Cuối</w:t></w:r></w:p>'+
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:t>1</w:t></w:r></w:p>'+
  '<w:p><w:r><w:t>A</w:t></w:r><w:hyperlink w:anchor="a"><w:r><w:t>LINK</w:t></w:r></w:hyperlink><w:r><w:t>B</w:t></w:r></w:p>';
  const template=await readDocxTemplate(makeDocx(body));
  const [one,two,three]=template.paragraphs;
  assert.equal(one.text,'Họ tên:\t....\nCuối');
  const index=one.text.indexOf('....');
  assert.ok(markDocxRange(template,one.id,index,index+4));
  assert.throws(()=>markDocxRange(template,one.id,index-1,index+4),DocxError);
  assert.equal(two.selectable,false);
  assert.throws(()=>markDocxRange(template,two.id,0,1),DocxError);
  assert.equal(three.text,'ALINKB');
  assert.throws(()=>markDocxRange(template,three.id,0,6),DocxError);
  assert.throws(()=>markDocxRange(template,three.id,1,5),DocxError);
});

test('invalid ZIP, duplicate/traversal paths, bad XML, unsafe rels and malicious field rejected',async()=>{
  await assert.rejects(readDocxTemplate(enc.encode('not a docx')),DocxError);
  const original=makeDocx();
  await assert.rejects(readDocxTemplate(original.slice(0,-8)),DocxError);
  const corrupt=original.slice();
  // Flip one byte in a local compressed payload; CRC or deflate must fail.
  const headerView=new DataView(corrupt.buffer);
  const offset=30+headerView.getUint16(26,true)+headerView.getUint16(28,true);
  corrupt[offset+3]^=0xff;
  await assert.rejects(readDocxTemplate(corrupt),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx(defaultBody,{'../escape.txt':enc.encode('x')})),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx(defaultBody,{'WORD/DOCUMENT.XML':enc.encode('x')})),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx(defaultBody,{'word/document.xml':enc.encode('<bad')})),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx(defaultBody,{'word/document.xml':enc.encode('<!DOCTYPE a [<!ENTITY x "bad">]><a>&x;</a>')})),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx(defaultBody,{'word/vbaProject.bin':new Uint8Array([1,2,3])})),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx(defaultBody,{'word/_rels/document.xml.rels':enc.encode(prefix+`<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${officeRels}/image" Target="https://example.test/remote.png" TargetMode="External"/></Relationships>`)})),DocxError);
  await assert.rejects(readDocxTemplate(makeDocx('<w:p><w:r><w:instrText>DDEAUTO unsafe</w:instrText></w:r></w:p>')),DocxError);
});

import {preflightDocxJob,runDocxJob,DocxJobValidationError,type DocxJobOptions} from '../src/docx/job.ts';
import {splitDocxParagraph,rangesOverlap} from '../src/docx/editor-model.ts';
import {packageBatch} from '../src/batch/index.ts';
import PostalMime from 'postal-mime';
import {createHash} from 'node:crypto';
import type {DataSet} from '../src/contracts.ts';

async function jobFixture():Promise<DocxJobOptions>{
  const sourceBytes=makeDocx('<w:p><w:r><w:t>Họ tên: {ten} / Mã: {ma}</w:t></w:r></w:p>');
  const template=await readDocxTemplate(sourceBytes);
  const fields=template.fields;
  const columns=['Họ tên','Mã','Email','Đơn vị'];
  const data:DataSet={sourceName:'Gửi mẫu.csv',sheetName:'Sheet1',columns,warnings:[],rows:[
    {id:'S1-R9',values:{'Họ tên':'An','Mã':'009','Email':'an@example.com','Đơn vị':'Đơn vị 1'}},
    {id:'S1-R2',values:{'Họ tên':'An','Mã':'002','Email':'binh@example.com','Đơn vị':'Đơn vị 2'}},
    {id:'S1-R20',values:{'Họ tên':'Bình','Mã':'020','Email':'chi@example.com','Đơn vị':'Đơn vị 3'}},
  ]};
  const labels:Record<string,string>={ten:'Họ tên',ma:'Mã',don_vi:'Đơn vị'};
  return {data,sourceBytes,template,fields,bindings:fields.map(field=>({fieldId:field.id,column:labels[field.label]})),filenameColumn:'Họ tên',
    email:{recipientColumn:'Email',sender:'office@example.com',subjectTemplate:'Hồ sơ {Mã}',bodyTemplate:'Chào {Họ tên},\nMã của bạn là {Mã}.'}};
}

test('DOCX job: exact row IDs, 3 documents + verified 3 EMLs, duplicate names safely separated',async()=>{
  const options=await jobFixture();
  assert.ok((await preflightDocxJob(options)).valid);
  const report=await runDocxJob(options);
  assert.equal(report.succeeded,3);
  assert.equal(report.failed,0);
  assert.deepEqual(report.results.map(row=>row.id),options.data.rows.map(row=>row.id));
  assert.equal(new Set(report.results.map(row=>row.filename)).size,3);
  for(const [i,result] of report.results.entries()) {
    const row=options.data.rows[i];
    const values=row.values;
    const document=result.documents[0];
    const parsed=await readDocxTemplate(document.bytes);
    assert.equal(parsed.paragraphs[0].text,`Họ tên: ${values['Họ tên']} / Mã: ${values['Mã']}`);
    assert.equal(parsed.paragraphs[1].text,`Đơn vị: ${values['Đơn vị']}`);
    const mail=await PostalMime.parse(result.eml!.bytes);
    assert.equal(mail.to?.[0].address,values.Email);
    assert.equal(mail.subject,`Hồ sơ ${values['Mã']}`);
    assert.equal(mail.attachments[0].filename,document.filename);
    const hash=(b:Uint8Array|ArrayBuffer)=>createHash('sha256').update(new Uint8Array(b)).digest('hex');
    assert.equal(hash(mail.attachments[0].content as Uint8Array|ArrayBuffer),hash(document.bytes));
  }
  const zip=unzipSync(packageBatch(report));
  assert.equal(Object.keys(zip).length,8);
  assert.equal(JSON.parse(dec(zip['report.json'])).succeeded,3);
});

test('DOCX job preflights every row before any generation and rejects changed mapping',async()=>{
  const options=await jobFixture();
  options.data.rows[1].values.Email='bad@example.com\nBcc:evil@example.com';
  options.data.rows[2].values['Mã']='';
  const audit=await preflightDocxJob(options);
  assert.equal(audit.valid,false);
  assert.ok(audit.issues.some(i=>i.rowId==='S1-R2'&&i.code==='invalid_email'));
  assert.ok(audit.issues.some(i=>i.rowId==='S1-R20'&&i.code==='empty_required'));
  await assert.rejects(runDocxJob(options),DocxJobValidationError);
  const stale=await jobFixture();
  stale.bindings[0].fieldId='deleted-field';
  await assert.rejects(runDocxJob(stale),DocxJobValidationError);
});

test('DOCX job survives cancellation and later source-state mutations without cross-row contamination',async()=>{
  const options=await jobFixture();
  const controller=new AbortController();
  const report=await runDocxJob({...options,signal:controller.signal,onProgress:progress=>{
    if(progress.completed===1){
      options.data.rows[1].values['Email']='wrong@example.com';
      controller.abort();
    }
  }});
  assert.equal(report.succeeded,1);
  assert.equal(report.cancelled,2);
  assert.equal(report.results[1].documents.length,0);
  assert.equal(report.results[1].eml,undefined);
  assert.equal(report.aborted,true);
  const second=await jobFixture();
  const secondReport=await runDocxJob({...second,onProgress:progress=>{
    if(progress.completed===1){
      second.data.rows[1].values['Email']='mutated@example.com';
      second.data.rows[1].values['Mã']='999';
    }
  }});
  const mail=await PostalMime.parse(secondReport.results[1].eml!.bytes);
  assert.equal(mail.to?.[0].address,'binh@example.com');
  assert.equal(mail.subject,'Hồ sơ 002');
});

test('editor model: edit pieces preserve exact selectable offsets; preview only replaces marked ranges',async()=>{
  const options=await jobFixture();
  const p=options.template.paragraphs[0];
  const fields=options.fields.filter(field=>field.paragraphId===p.id);
  const edit=splitDocxParagraph(p,fields,'edit');
  assert.equal(edit.invalid,false);
  assert.equal(edit.pieces.map(piece=>piece.text).join(''),p.text);
  assert.deepEqual(edit.pieces.filter(piece=>piece.kind==='field').map(piece=>piece.number),[1,2]);
  const partial=splitDocxParagraph(p,fields,'preview',{[fields[0].id]:'Bình'});
  assert.equal(partial.pieces.map(piece=>piece.text).join(''),'Họ tên: Bình / Mã: ⟨Chưa liên kết⟩');
  assert.equal(partial.pieces.filter(piece=>piece.missing).length,1);
  assert.ok(!rangesOverlap(fields[0],fields[1]));
  assert.ok(rangesOverlap(fields[0],fields[0]));
  const overlap=splitDocxParagraph(p,[fields[0],fields[0]],'edit');
  assert.equal(overlap.invalid,true);
});
