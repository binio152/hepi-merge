import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import PostalMime from 'postal-mime';
import {zipSync} from 'fflate';
import {buildEml, verifyEml, EmlValidationError, normalizeEmailAddress, validateEmlFilename} from '../src/mail/index.ts';
import type {EmailRequest, Attachment} from '../src/contracts.ts';

const enc = new TextEncoder();
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const hash = (bytes: ArrayBuffer | Uint8Array) => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');

// Minimal, real one-page PDFs: each distinct attachment contains its row ID.
function createPdf(id: string): Uint8Array {
  const stream = `BT /F1 18 Tf 36 720 Td (Record ${id}) Tj ET`;
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const [index, data] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index+1} 0 obj\n${data}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc.encode(pdf);
}

function createDocx(name: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml':enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels':enc.encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml':enc.encode(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${name}</w:t></w:r></w:p></w:body></w:document>`),
  });
}

const fixture1: EmailRequest = {sender:'office@example.com',recipient:'nguyen.van.an@example.com',
  subject:'[Thông báo] Giấy xác nhận của Nguyễn Văn An',body:'Kính gửi anh An,\n\nĐính kèm giấy xác nhận số 0001.\nTrân trọng!\n',
  attachments:[{filename:'0001 - Nguyễn Văn An.pdf',mimeType:'application/pdf',bytes:createPdf('0001')}]};
const fixture2: EmailRequest = {recipient:'tran.thi.binh@example.com',
  subject:'Biên bản bàn giao – Trần Thị Bình',body:'Kính gửi chị Bình,\r\nXin kiểm tra tài liệu đính kèm.\r\n\r\n',
  attachments:[{filename:'Biên bản bàn giao - người nhận Trần Thị Bình.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',bytes:createDocx('Trần Thị Bình')},
    {filename:'0002 - Trần Thị Bình.pdf',mimeType:'application/pdf',bytes:createPdf('0002')}]};
const fixture3: EmailRequest = {sender:'office@example.com',recipient:'le+2026@example.com',
  subject:'Hồ sơ tổng hợp kiểm thử '.repeat(20)+'日本語 và tiếng Việt 🚀',body:'Xin chào,\n  Địa chỉ:\tTP.HCM\n\n<script>Không phải HTML</script>\n\n',
  attachments:[{filename:'Giấy xác nhận tham dự chương trình và thông tin của Lê Thị Hương.pdf',mimeType:'application/pdf',bytes:createPdf('0003')},
    {filename:'Bản hướng dẫn.txt',mimeType:'text/plain',bytes:enc.encode('Kính gửi: Lê Thị Hương\n')}]};

for(const [index,fixture] of [fixture1,fixture2,fixture3].entries()){
  test(`realistic fixture ${index+1}: EML contains exact address, body, filenames, bytes`,async()=>{
    const eml=await buildEml(fixture,`Hồ sơ ${index+1}.eml`);
    assert.equal(eml.filename,`Hồ sơ ${index+1}.eml`);
    assert.equal(eml.mimeType,'message/rfc822');
    const parsed=await PostalMime.parse(eml.bytes);
    assert.equal(parsed.to?.[0]?.address, fixture.recipient);
    assert.equal(parsed.from?.address, fixture.sender);
    assert.equal(parsed.subject, fixture.subject);
    assert.equal(parsed.text, fixture.body.replace(/\r\n|\r|\n/g,'\r\n'));
    assert.equal(parsed.html, undefined);
    assert.equal(parsed.attachments.length, fixture.attachments.length);
    for (const [i, actual] of parsed.attachments.entries()) {
      const expected=fixture.attachments[i];
      assert.equal(actual.filename,expected.filename);
      assert.equal(actual.mimeType,expected.mimeType);
      assert.equal(actual.disposition,'attachment');
      assert.notEqual(typeof actual.content,'string');
      assert.equal(hash(actual.content as Uint8Array | ArrayBuffer),hash(expected.bytes));
    }
    const raw=decode(eml.bytes);
    assert.match(raw,/\r\nX-Unsent: 1\r\n/);
    assert.match(raw,/\r\n--[a-z0-9]+--\r\n$/);
    assert.doesNotMatch(raw,/\r(?!\n)|(?<!\r)\n/);
    assert.ok(raw.split('\r\n').every(line=>line.length <= 998));
    for (const word of raw.match(/=\?UTF-8\?B\?[^?]+\?=/g) ?? []) assert.ok(word.length <= 75);
    await verifyEml(fixture,eml.bytes);
  });
}

test('unique draft IDs across repeated generation; request attachments are not modified',async()=>{
  const copy=fixture1.attachments[0].bytes.slice();
  const first=await buildEml(fixture1);
  const second=await buildEml(fixture1);
  assert.notEqual((await PostalMime.parse(first.bytes)).messageId,(await PostalMime.parse(second.bytes)).messageId);
  assert.deepEqual(fixture1.attachments[0].bytes,copy);
});

test('Unicode attachment parameters are not duplicated by an ASCII fallback',async()=>{
  const request: EmailRequest={recipient:'test@example.com',subject:'Unicode filename',body:'Test',attachments:[
    {filename:'Hướng dẫn chung.txt',mimeType:'text/plain',bytes:enc.encode('common')},
    {filename:'한글.txt',mimeType:'text/plain',bytes:enc.encode('Korean')},
    {filename:'a.txt',mimeType:'text/plain',bytes:enc.encode('ASCII')},
  ]};
  const eml=await buildEml(request);
  const raw=decode(eml.bytes);
  assert.equal((raw.match(/^ filename="a\.txt"$/gm) ?? []).length,1);
  assert.equal((raw.match(/^ filename="/gm) ?? []).length,1);
  assert.equal((raw.match(/^ name="/gm) ?? []).length,1);
  assert.match(raw,/^ filename\*(?:0\*)?=UTF-8''/m);
  assert.deepEqual((await PostalMime.parse(eml.bytes)).attachments.map(part=>part.filename),request.attachments.map(part=>part.filename));
});

test('empty plain text and no attachments works without silently introducing HTML or From',async()=>{
  const req={recipient:'test@example.com',subject:'Tệp nháp không đính kèm',body:'',attachments:[]};
  const result=await buildEml(req);
  const parsed=await PostalMime.parse(result.bytes);
  assert.equal(parsed.text ?? '', '');
  assert.equal(parsed.html,undefined);
  assert.equal(parsed.from,undefined);
  assert.equal(parsed.attachments.length,0);
  assert.ok(!decode(result.bytes).includes('draft@'));
});

test('one mailbox only; reject malformed, multiple or injected addresses',()=>{
  for(const value of ['', 'a@b', 'a..b@example.com','a@-example.com','a@example..com','a@example.com,other@example.com','Tôi <a@example.com>','a@example.com\r\nBcc:bad@example.com','ä@example.com', 'a@example.com\t']){
    assert.throws(()=>normalizeEmailAddress(value),EmlValidationError,value);
  }
  assert.equal(normalizeEmailAddress('  an+001@example.com  '),'an+001@example.com');
});

test('unsafe filenames rejected including traversal, device names and controls',()=>{
  for(const value of ['..','../secret.pdf','a/b.pdf','a\\b.pdf','C:thing.pdf','a.pdf\r\nX-Evil: yes','CON.pdf','NUL','a.pdf.',' a.pdf','a"quoted.pdf','a\u202e.pdf']){
    assert.throws(()=>validateEmlFilename(value),EmlValidationError,value);
  }
  assert.doesNotThrow(()=>validateEmlFilename('Trần Thị Bình.pdf'));
});

test('reject invalid headers, bad MIME and empty attachment',async()=>{
  const badRequests: EmailRequest[]=[
    {...fixture1,subject:'title\r\nCc:someone@example.com'},
    {...fixture1,subject:'  '},
    {...fixture1,sender:'bad@example.com\r\nBcc:x@example.com'},
    {...fixture1,body:'abc\0def'},
    {...fixture1,attachments:[{...fixture1.attachments[0],mimeType:'application/pdf; boundary=evil'}]},
    {...fixture1,attachments:[{...fixture1.attachments[0],filename:'foo\r\nCc:bad.pdf'}]},
    {...fixture1,attachments:[{...fixture1.attachments[0],mimeType:'multipart/mixed'}]},
    {...fixture1,attachments:[{...fixture1.attachments[0],bytes:new Uint8Array()}]},
    {...fixture1,attachments:[...fixture1.attachments,{...fixture1.attachments[0],filename:fixture1.attachments[0].filename.toUpperCase()}]},
  ];
  for(const request of badRequests) await assert.rejects(buildEml(request),EmlValidationError);
  await assert.rejects(buildEml(fixture1,'a.pdf'),EmlValidationError);
});

test('fail closed when row recipient, title, body, filename or attachment bytes are changed',async()=>{
  const file=await buildEml(fixture1);
  const changedAttachment={...fixture1.attachments[0],bytes:createPdf('9999')};
  for(const wrong of [
    {...fixture1,recipient:'someone.else@example.com'},
    {...fixture1,subject:'Tiêu đề khác'},
    {...fixture1,body:fixture1.body+'X'},
    {...fixture1,attachments:[{...fixture1.attachments[0],filename:'9999.pdf'}]},
    {...fixture1,attachments:[changedAttachment]},
    {...fixture1,attachments:[]},
    {...fixture1,sender:undefined},
  ]) await assert.rejects(verifyEml(wrong,file.bytes),EmlValidationError);
});

test('fail closed when raw EML is malformed, additional recipient, truncated or missing closing boundary',async()=>{
  const file=await buildEml(fixture1);
  const raw=decode(file.bytes);
  for(const bad of [
    raw.replace('To: <nguyen.van.an@example.com>','To: <nguyen.van.an@example.com>, <bad@example.com>'),
    raw.replace('X-Unsent: 1','X-Unsent: 0'),
    raw.replace('X-Unsent: 1','X-Unsent: 1\r\nBcc: bad@example.com'),
    raw.replace(/--[a-z0-9]+--\r\n$/,''),
    raw.replace(/\r\n/g,'\n'),
    raw+'garbage',
    raw.replace('MIME-Version: 1.0','MIME-Version: 9.9'),
  ]) await assert.rejects(verifyEml(fixture1,enc.encode(bad)),EmlValidationError);
});

test('verify distinguishes attachment order even when both PDFs have equal length',async()=>{
  const a: Attachment={filename:'001.pdf',mimeType:'application/pdf',bytes:createPdf('001')};
  const b: Attachment={filename:'002.pdf',mimeType:'application/pdf',bytes:createPdf('002')};
  const request={recipient:'test@example.com',subject:'Two distinct documents',body:'A and B',attachments:[a,b]};
  const file=await buildEml(request);
  assert.equal(a.bytes.length,b.bytes.length);
  await assert.rejects(verifyEml({...request,attachments:[b,a]},file.bytes),EmlValidationError);
  await assert.rejects(verifyEml({...request,attachments:[{...a,bytes:b.bytes},{...b,bytes:a.bytes}]},file.bytes),EmlValidationError);
});
