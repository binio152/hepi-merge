import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import { PDFDocument, StandardFonts, degrees, rgb, PDFName, PDFString, PDFDict } from '@pdfme/pdf-lib';
import type {Schema} from '@pdfme/common';
import {addPdfField, nudgePdfField, createBlankPdfTemplate, createPdfTemplate, readPdfTemplate, generatePdf, getPdfFields, pdfPlugins, validatePdfInputs, validatePdfTemplate} from '../src/pdf/engine';
const fontBytes=readFileSync(new URL('../src/pdf/assets/NotoSans-Regular.ttf',import.meta.url));
const opts={fontBytes};
function field(name:string,x=15,y=25,width=100,height=12):Schema {
  return {...pdfPlugins.Text.propPanel.defaultSchema,name,position:{x,y},width,height,required:true};
}
const bytesHash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const hasPdftotext = spawnSync('pdftotext',['-v']).status===0;
function extractText(bytes:Uint8Array) {
  const dir=mkdtempSync(join(tmpdir(),'hepi-pdf-'));
  try {
    const path=join(dir,'out.pdf');writeFileSync(path,bytes);
    return execFileSync('pdftotext',['-layout',path,'-'],{encoding:'utf8'});
  } finally {rmSync(dir,{recursive:true,force:true});}
}
async function simpleBase(rotations:number[]=[0]) {
  const doc=await PDFDocument.create();
  const font=await doc.embedFont(StandardFonts.Helvetica);
  rotations.forEach((r,i)=>{
    const page = doc.addPage(i===1?[480,280]:[595,842]);
    page.drawText('Template '+(i+1), {x:30,y:page.getHeight()-45,size:12,font});
    page.drawRectangle({x:10,y:15,width:25,height:30,color:rgb(.8,.1,.2)});
    if(r)page.setRotation(degrees(r));
  });
  return doc.save();
}

test('import and generate independent Vietnamese PDFs from an unchanged real base template', async ()=>{
  const source=await simpleBase();
  const hash=bytesHash(source);
  const template=await readPdfTemplate(new File([new Uint8Array(source)],'base.pdf',{type:'application/pdf'}));
  template.schemas[0]!.push(field('ho_ten'),field('ma_hs',15,45));
  assert.deepEqual(getPdfFields(template).map(x=>[x.id,x.page,x.number]),[['ho_ten',1,1],['ma_hs',1,2]]);
  assert.deepEqual(await validatePdfTemplate(template),[]);
  const rowA={ho_ten:'Nguyễn Thị Ánh',ma_hs:'0007'};
  const rowB={ho_ten:'Trần Văn Bình',ma_hs:'0008'};
  const a=await generatePdf(template,rowA,opts), b=await generatePdf(template,rowB,opts);
  assert.equal((await PDFDocument.load(a)).getPageCount(),1);
  assert.equal((await PDFDocument.load(b)).getPageCount(),1);
  assert.equal(bytesHash(source),hash);
  assert.notEqual(bytesHash(a),bytesHash(b));
  if(hasPdftotext){
    const aText=extractText(a),bText=extractText(b);
    assert.match(aText,/Template 1/);assert.match(aText,/Nguyễn Thị Ánh/);assert.match(aText,/0007/);assert.doesNotMatch(aText,/Trần Văn Bình|0008/);
    assert.match(bText,/Template 1/);assert.match(bText,/Trần Văn Bình/);assert.match(bText,/0008/);assert.doesNotMatch(bText,/Nguyễn Thị Ánh|0007/);
  }
});

test('mixed portrait/landscape and 90/180/270 rotations normalize; output page sizes are correct',async()=>{
  const source=await simpleBase([0,90,180,270]);
  const template=await createPdfTemplate(source);
  assert.equal(template.schemas.length,4);
  template.schemas.forEach((page,i)=>page.push(field('field'+i,20,35,45,12)));
  assert.deepEqual(await validatePdfTemplate(template),[]);
  const cells=Object.fromEntries([0,1,2,3].map(i=>['field'+i,'Trang số '+(i+1)]));
  const output=await generatePdf(template,cells,opts);
  const out=await PDFDocument.load(output);
  assert.deepEqual(out.getPages().map(page=>[page.getWidth(),page.getHeight(),page.getRotation().angle]),[
    [595,842,0],[280,480,0],[595,842,0],[842,595,0],
  ]);
  if(hasPdftotext){
    const t=extractText(output);
    ['Trang số 1','Trang số 2','Trang số 3','Trang số 4'].forEach(value=>assert.ok(t.includes(value),value+' missing'));
  }
});

test('blank source page is normalized and can receive a field', async()=>{
  const doc=await PDFDocument.create();doc.addPage([595,842]);
  const template=await createPdfTemplate(await doc.save());
  template.schemas[0]!.push(field('ho_ten'));
  const output=await generatePdf(template,{ho_ten:'Ánh'},opts);
  assert.equal((await PDFDocument.load(output)).getPageCount(),1);
  if(hasPdftotext)assert.match(extractText(output),/Ánh/);
});

test('invalid PDF and crop containing hidden regions are refused',async()=>{
  await assert.rejects(createPdfTemplate(new TextEncoder().encode('not a pdf')),/Không nhận diện/);
  const doc=await PDFDocument.load(await simpleBase());
  doc.getPage(0).setCropBox(0,0,500,600);
  await assert.rejects(createPdfTemplate(await doc.save()),/nội dung ngoài vùng cắt/);
});

test('forms, annotations and optional-content layer indicators are refused',async()=>{
  const doc=await PDFDocument.load(await simpleBase());
  doc.getForm().createTextField('field').addToPage(doc.getPage(0),{x:20,y:100,width:100,height:30});
  await assert.rejects(createPdfTemplate(await doc.save()),/làm phẳng/);
  const ocg=await PDFDocument.load(await simpleBase());
  ocg.catalog.set(PDFName.of('OCProperties'),ocg.context.obj({}));
  await assert.rejects(createPdfTemplate(await ocg.save()),/làm phẳng/);
});

test('duplicate names, dangerous names and out-of-page fields are errors',async()=>{
  const template=createBlankPdfTemplate();
  template.schemas[0]!.push(field('same'),field('same',200,290),field('constructor'));
  const codes=(await validatePdfTemplate(template)).map(i=>i.code);
  assert.ok(codes.includes('duplicate-field-id'));
  assert.ok(codes.includes('invalid-field-id'));
  assert.ok(codes.includes('outside-page'));
  await assert.rejects(generatePdf(template,{same:'a',constructor:'b'},opts),/Tên trường/);
});

test('unmapped, required blank, unsupported glyphs and overflowing text fail closed',async()=>{
  const template=createBlankPdfTemplate();
  template.schemas[0]!.push(field('missing',10,10,50,10),field('blank',10,30),field('glyph',10,50),
    field('overflow',10,70,10,4));
  const issues=await validatePdfInputs(template,{blank:' ',glyph:'🙂',overflow:'Họ và tên rất dài không đủ chỗ trong khung rất bé'},opts);
  const byId=Object.fromEntries(issues.map(i=>[i.fieldId,i.code]));
  assert.equal(byId.missing,'unmapped');assert.equal(byId.blank,'required');
  assert.equal(byId.glyph,'unsupported-glyph');assert.equal(byId.overflow,'text-overflow');
});

test('optional blank accepted only if explicitly mapped; output independent of extra input keys',async()=>{
  const template=createBlankPdfTemplate();
  template.schemas[0]!.push({...field('optional'),required:false});
  assert.equal((await validatePdfInputs(template,{},opts))[0]?.code,'unmapped');
  assert.deepEqual(await validatePdfInputs(template,{optional:''},opts),[]);
  const result=await generatePdf(template,{optional:'',other:'must not appear'},opts);
  if(hasPdftotext)assert.doesNotMatch(extractText(result),/must not appear|Nội dung/);
});

test('external PDF and images and static/transparent fields are refused',async()=>{
  const remote={basePdf:'https://example.com/malicious.pdf',schemas:[[field('name')]]};
  assert.equal((await validatePdfTemplate(remote))[0]?.code,'remote-base');
  const template=createBlankPdfTemplate();
  template.schemas[0]!.push({...pdfPlugins.Image.propPanel.defaultSchema,name:'img',position:{x:10,y:10}},field('name'));
  const imageIssues=await validatePdfInputs(template,{img:'https://example.com/a.png',name:'A'},opts);
  assert.equal(imageIssues.find(i=>i.fieldId==='img')?.code,'invalid-image');
  template.schemas[0]![1]!.opacity=0;
  assert.ok((await validatePdfTemplate(template)).some(i=>i.code==='invisible-field'));
});

test('abort before or during batch generation does not return partial file',async()=>{
  const template=createBlankPdfTemplate();
  template.schemas[0]!.push(field('name'));
  const controller=new AbortController();controller.abort();
  await assert.rejects(generatePdf(template,{name:'A'},{...opts,signal:controller.signal}),{name:'AbortError'});
});

test('quick field insertion makes unique positions and accessible page-specific numbers',async()=>{
  const template=await createPdfTemplate(await simpleBase([0,90]));
  const a=await addPdfField(template,'text',0),b=await addPdfField(a,'qrcode',0),c=await addPdfField(b,'image',1);
  assert.deepEqual(getPdfFields(c).map(f=>[f.number,f.page,f.type]),[[1,1,'text'],[2,1,'qrcode'],[3,2,'image']]);
  assert.deepEqual(await validatePdfTemplate(c),[]);
  assert.notDeepEqual(c.schemas[0]![0]!.position,c.schemas[0]![1]!.position);
});
test('a single wide character cannot overflow an unreasonably narrow text field',async()=>{
  const t=createBlankPdfTemplate();
  t.schemas[0]!.push({...field('wide',10,10,.2,80),fontSize:40});
  assert.equal((await validatePdfInputs(t,{wide:'W'},opts)).find(i=>i.fieldId==='wide')?.code,'text-overflow');
});
test('real PDF output can include a QR and a local PNG without external requests',async()=>{
  let t=await addPdfField(createBlankPdfTemplate(),'text');
  t=await addPdfField(t,'qrcode');
  t=await addPdfField(t,'image');
  const fields=getPdfFields(t);
  const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aCZkAAAAASUVORK5CYII=';
  const values=Object.fromEntries(fields.map(f=>[f.id,f.type==='text'?'Bản kiểm thử':f.type==='qrcode'?'HEPI-123':pixel]));
  assert.deepEqual(await validatePdfInputs(t,values,opts),[]);
  const bytes=await generatePdf(t,values,opts);
  assert.equal((await PDFDocument.load(bytes)).getPageCount(),1);
  if(hasPdftotext)assert.match(extractText(bytes),/Bản kiểm thử/);
});

test('ordinary fixed PDF URLs survive output; active annotation actions are refused',async()=>{
  const d=await PDFDocument.load(await simpleBase());
  const p=d.getPage(0);
  const a=d.context.obj({
    Type:PDFName.of('Annot'),Subtype:PDFName.of('Link'),Rect:[20,20,80,40],
    A:{S:PDFName.of('URI'),URI:PDFString.of('https://example.com/contact')},
  });
  p.node.addAnnot(d.context.register(a));
  const t=await createPdfTemplate(await d.save());
  t.schemas[0]!.push(field('name'));
  const result=await PDFDocument.load(await generatePdf(t,{name:'Trần Văn An'},opts));
  assert.equal(result.getPage(0).node.Annots()?.size(),1);
  const link=result.getPage(0).node.Annots()?.lookupMaybe(0,PDFDict)?.lookupMaybe(PDFName.of('A'),PDFDict)?.lookupMaybe(PDFName.of('URI'),PDFString);
  assert.equal(link?.decodeText(),'https://example.com/contact');
  const bad=await PDFDocument.load(await simpleBase());
  bad.getPage(0).node.addAnnot(bad.context.register(bad.context.obj({
    Type:PDFName.of('Annot'),Subtype:PDFName.of('Link'),Rect:[20,20,80,40],A:{S:PDFName.of('JavaScript'),JS:PDFString.of('doSomething()')}
  })));
  await assert.rejects(createPdfTemplate(await bad.save()),/không an toàn/);
});


test('mobile nudge preserves unique field ID and immutable source while clamping rotated bounds',async()=>{
  const t=createBlankPdfTemplate(100,100);
  const fixed=field('fixed',4,6,20,10);
  t.schemas[0]!.push(fixed,{...field('move',15,20,20,10),rotate:90});
  const moved=await nudgePdfField(t,'move',2,-2);
  assert.deepEqual(moved.schemas[0]![1]!.position,{x:17,y:18});
  assert.deepEqual(t.schemas[0]![1]!.position,{x:15,y:20});
  assert.equal(moved.schemas[0]![0],fixed);
  assert.equal(moved.schemas[0]![1]!.name,'move');
  let edge=moved;for(let i=0;i<12;i++)edge=await nudgePdfField(edge,'move',-10,-10);
  assert.equal(edge.schemas[0]![1]!.position.x,0);
  assert.ok(edge.schemas[0]![1]!.position.y>=5-1e-6);
  assert.deepEqual(await validatePdfTemplate(edge),[]);
  await assert.rejects(nudgePdfField(edge,'missing',2,0),/Không xác định/);
  await assert.rejects(nudgePdfField({...edge,schemas:[[...edge.schemas[0]!,{...edge.schemas[0]![1]!}]]},'move',2,0),/Không xác định/);
});
