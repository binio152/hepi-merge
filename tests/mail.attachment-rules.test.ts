import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync} from 'fflate';
import PostalMime from 'postal-mime';
import {buildEml,MAX_EML_ATTACHMENT_BYTES} from '../src/mail/index.ts';
import {prepareAttachmentRules,normalizeLocalAttachment,AttachmentRuleError,type AttachmentRule} from '../src/mail/attachment-rules.ts';
import type {Attachment} from '../src/contracts.ts';

const enc=new TextEncoder();
const info=normalizeLocalAttachment('Hướng dẫn.txt',enc.encode('Thông tin chung\n'));
const aOnly=normalizeLocalAttachment('Thông báo A.pdf',enc.encode('%PDF-1.4\nQA bytes'));
const bOnly=normalizeLocalAttachment('Ảnh B.png',new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2]),'image/png');
const gen=(name:string,code:string):Attachment=>({filename:name,mimeType:'application/pdf',bytes:enc.encode(`%PDF-1.4\n${code}`)});
const roster=['S1-R9','S1-R2','S1-R30'];
const rules:AttachmentRule[]=[
  {id:'all',scope:'all',files:[info]},
  {id:'group-a',scope:'selected',rowIds:[roster[0],roster[2]],files:[aOnly]},
  {id:'group-b',scope:'selected',rowIds:[roster[1]],files:[bOnly]},
];

test('all and selected rules resolve exact stable row IDs, generated first, rule order; EML roundtrip',async()=>{
  const plan=prepareAttachmentRules(rules,roster);
  assert.equal(plan.summary.rowCount,3);
  assert.equal(plan.summary.fileCount,3);
  assert.equal(plan.summary.attachmentOccurrences,6);
  assert.equal(plan.summary.knownAttachmentBytes,info.bytes.length*3+aOnly.bytes.length*2+bOnly.bytes.length);
  assert.ok(plan.summary.estimatedExtraEmlBytes>plan.summary.knownAttachmentBytes);
  assert.match(plan.warnings[0],/lặp/);
  const byId=[
    [roster[2],aOnly,'third@example.test'],
    [roster[0],aOnly,'first@example.test'],
    [roster[1],bOnly,'second@example.test'],
  ]as const;
  for(const [id,expected,recipient] of byId){
    const doc=gen(id+'.pdf',id);
    const files=plan.resolve(id,[doc]);
    assert.deepEqual(files.map(a=>a.filename),[doc.filename,info.filename,expected.filename]);
    const message=await buildEml({recipient,subject:'Hồ sơ '+id,body:'Đính kèm',attachments:files});
    const parsed=await PostalMime.parse(message.bytes);
    assert.equal(parsed.to?.[0].address,recipient);
    assert.deepEqual(parsed.attachments.map(a=>a.filename),files.map(a=>a.filename));
    for(const [i,attachment] of parsed.attachments.entries())assert.deepEqual(new Uint8Array(attachment.content as ArrayBuffer),files[i].bytes);
  }
});

test('reject stale or ambiguous rules: empty selected roster, unknown/duplicated IDs, empty files, mixed scope',()=>{
  const invalid:AttachmentRule[][]=[
    [{id:'x',scope:'selected',rowIds:[],files:[info]}],
    [{id:'x',scope:'selected',rowIds:['not-in-roster'],files:[info]}],
    [{id:'x',scope:'selected',rowIds:[roster[0],roster[0]],files:[info]}],
    [{id:'x',scope:'all',rowIds:[roster[0]],files:[info]}],
    [{id:'x',scope:'all',files:[]}],
    [{id:'x',scope:'all',files:[info]},{id:'x',scope:'all',files:[bOnly]}],
  ];
  invalid.forEach(rules=>assert.throws(()=>prepareAttachmentRules(rules,roster),AttachmentRuleError));
  assert.throws(()=>prepareAttachmentRules(rules,[roster[0],roster[0]]),AttachmentRuleError);
  const plan=prepareAttachmentRules(rules,roster);
  assert.throws(()=>plan.resolve('new-row'),AttachmentRuleError);
});

test('duplicate filenames blocked only if applicable to same person, including planned generated document',()=>{
  const upper={...info,filename:'HƯỚNG DẪN.TXT'};
  assert.throws(()=>prepareAttachmentRules([
    {id:'all',scope:'all',files:[info]},
    {id:'selected',scope:'selected',rowIds:[roster[0]],files:[upper]},
  ],roster),AttachmentRuleError);
  const plan=prepareAttachmentRules([
    {id:'first',scope:'selected',rowIds:[roster[0]],files:[info]},
    {id:'other',scope:'selected',rowIds:[roster[1]],files:[upper]},
  ],roster);
  assert.deepEqual(plan.resolve(roster[0]).map(f=>f.filename),[info.filename]);
  assert.deepEqual(plan.resolve(roster[1]).map(f=>f.filename),[upper.filename]);
  assert.throws(()=>plan.estimateRow(roster[0],[{filename:'HƯỚNG DẪN.TXT'}]),AttachmentRuleError);
  assert.throws(()=>plan.resolve(roster[0],[{...info,filename:'HƯỚNG DẪN.TXT'}]),AttachmentRuleError);
  assert.doesNotThrow(()=>plan.estimateRow(roster[2],[{filename:'HƯỚNG DẪN.TXT'}]));
});

test('message count and decoded attachment size limits include generated output; no oversized fixture needed',()=>{
  const many=Array.from({length:64},(_,i)=>normalizeLocalAttachment(`file-${i}.txt`,enc.encode('x')));
  const full=prepareAttachmentRules([{id:'all',scope:'all',files:many}],roster);
  assert.equal(full.estimateRow(roster[0]).attachmentCount,64);
  assert.throws(()=>full.estimateRow(roster[0],[{filename:'generated.pdf'}]),AttachmentRuleError);
  const plan=prepareAttachmentRules(rules,roster);
  const kept=plan.estimateRow(roster[0]).attachmentBytes;
  assert.doesNotThrow(()=>plan.estimateRow(roster[0],[{filename:'gen.pdf',byteLength:MAX_EML_ATTACHMENT_BYTES-kept}]));
  assert.throws(()=>plan.estimateRow(roster[0],[{filename:'gen.pdf',byteLength:MAX_EML_ATTACHMENT_BYTES-kept+1}]),AttachmentRuleError);
  assert.throws(()=>plan.estimateRow(roster[0],[{filename:'gen.pdf',byteLength:0}]),AttachmentRuleError);
  const unknown=plan.estimateRow(roster[0],[{filename:'gen.pdf'}]);
  assert.equal(unknown.unknownGeneratedSize,true);
  assert.ok(unknown.warnings.some(w=>w.includes('chưa biết')));
});

test('only safe local static formats: MIME normalization, basic signature, Office package shape, no remote filenames',()=>{
  assert.equal(normalizeLocalAttachment('Scan.PDF',enc.encode('%PDF-1.4\nQA'),'application/octet-stream').mimeType,'application/pdf');
  assert.equal(normalizeLocalAttachment('Bảng.csv',enc.encode('Tên,Mã\nAn,001'),'application/vnd.ms-excel').mimeType,'text/csv');
  assert.throws(()=>normalizeLocalAttachment('../../private.pdf',aOnly.bytes),AttachmentRuleError);
  assert.throws(()=>normalizeLocalAttachment('https://example.test/doc.pdf',aOnly.bytes),AttachmentRuleError);
  assert.throws(()=>normalizeLocalAttachment('foo.js',enc.encode('anything')),AttachmentRuleError);
  assert.throws(()=>normalizeLocalAttachment('foo.pdf',enc.encode('not pdf')),AttachmentRuleError);
  assert.throws(()=>normalizeLocalAttachment('foo.pdf',aOnly.bytes,'image/png'),AttachmentRuleError);
  assert.throws(()=>normalizeLocalAttachment('foo.csv',new Uint8Array([0xff,0xff])),AttachmentRuleError);
  const docx=zipSync({'[Content_Types].xml':enc.encode('<Types/>'),'_rels/.rels':enc.encode('<Relationships/>'),'word/document.xml':enc.encode('<w:document/>')});
  assert.equal(normalizeLocalAttachment('OK.docx',docx).mimeType,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.throws(()=>normalizeLocalAttachment('fake.xlsx',docx),AttachmentRuleError);
  const macro=zipSync({'[Content_Types].xml':enc.encode('<Types/>'),'_rels/.rels':enc.encode('<Relationships/>'),'word/document.xml':enc.encode('<w:document/>'),'word/vbaProject.bin':new Uint8Array([1])});
  assert.throws(()=>normalizeLocalAttachment('macro.docx',macro),AttachmentRuleError);
});

test('static bytes snapshot once and reused read-only: later source edits cannot change other messages',()=>{
  const source={filename:'Chung.txt',mimeType:'text/plain',bytes:enc.encode('Nội dung gốc')};
  const original=source.bytes.slice();
  const plan=prepareAttachmentRules([{id:'all',scope:'all',files:[source]}],roster);
  source.bytes.fill(0);source.filename='mutated.txt';
  const a=plan.resolve(roster[0]);
  a[0].filename='changed-local-record.txt';
  const b=plan.resolve(roster[1]);
  assert.equal(b[0].filename,'Chung.txt');
  assert.deepEqual(b[0].bytes,original);
  assert.equal(a[0].bytes,b[0].bytes); // reused source snapshot, not a per-row stored copy
  assert.equal(plan.summary.sourceBytes,original.length);
});

test('estimated static MIME size conservative against actual generated EML, generated size validated when known',async()=>{
  const plan=prepareAttachmentRules(rules,roster);
  const doc=gen('row.pdf','003');
  const req={recipient:'qa@example.test',subject:'Hồ sơ 003',body:'Nội dung',attachments:[doc]};
  const baseline=await buildEml(req);
  const withAttachments=await buildEml({...req,attachments:plan.resolve(roster[0],[doc])});
  const estimate=plan.estimateRow(roster[0],[{filename:doc.filename,byteLength:doc.bytes.length}]);
  assert.equal(estimate.unknownGeneratedSize,false);
  assert.ok(estimate.estimatedExtraEmlBytes>=withAttachments.bytes.length-baseline.bytes.length);
});

test('empty rules permit a regular or attachment-free draft but never resolve unknown roster ID',()=>{
  const plan=prepareAttachmentRules([],['one']);
  assert.deepEqual(plan.resolve('one'),[]);
  assert.equal(plan.summary.estimatedExtraEmlBytes,0);
  assert.equal(plan.estimateRow('one').attachmentCount,0);
  assert.throws(()=>plan.resolve('two'),AttachmentRuleError);
});

import {preflightAttachmentCandidate,activeAttachmentRules} from '../src/mail/AttachmentEditor.tsx';
const rosterRows=roster.map(id=>({id,values:{Name:id}}));

test('candidate UI metadata guard blocks overlapping filename before reading, allows disjoint group',()=>{
  assert.throws(()=>preflightAttachmentCandidate(rules,rosterRows,'selected',[roster[0]],[{name:aOnly.filename,size:100}]),/trùng|đã có/);
  assert.deepEqual(preflightAttachmentCandidate(rules,rosterRows,'selected',[roster[1]],[{name:aOnly.filename,size:100}]),[roster[1]]);
  assert.throws(()=>preflightAttachmentCandidate(rules,rosterRows,'all',[],[{name:'HƯỚNG DẪN.TXT',size:100}]),/đã có/);
  assert.throws(()=>preflightAttachmentCandidate(rules,rosterRows,'selected',['new-data-row'],[{name:'new.txt',size:100}]),/thay đổi/);
});
test('candidate guard reserves generated document capacity and mobile source budget without reading files',()=>{
  assert.throws(()=>preflightAttachmentCandidate([],rosterRows,'all',[],Array.from({length:64},(_,i)=>({name:i+'.txt',size:1}))),/63/);
  assert.throws(()=>preflightAttachmentCandidate(rules,rosterRows,'all',[],[{name:'new.txt',size:MAX_EML_ATTACHMENT_BYTES-info.bytes.length-aOnly.bytes.length}]),/32 MiB/);
  assert.throws(()=>preflightAttachmentCandidate(rules,rosterRows,'all',[],[{name:'new.txt',size:1024}],1024),/Tổng các tệp nguồn/);
  assert.throws(()=>preflightAttachmentCandidate([],rosterRows,'all',[],[{name:'bad.exe',size:5}]),/định dạng/i);
  const active=activeAttachmentRules(rules,[rosterRows[1]]);
  assert.deepEqual(active.map(r=>r.id),['all','group-b']);
  assert.deepEqual(active[1].rowIds,[roster[1]]);
});
