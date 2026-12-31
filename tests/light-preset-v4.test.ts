import assert from 'node:assert/strict';
import test from 'node:test';
import {pdfLayout,pdfSignature,restorePdfLayout,docxLayout,restoreDocxLayout,compatibleBindings,checkLightPresetSize} from '../src/light-preset';
import type {PdfTemplate} from '../src/pdf';
import type {DocxTemplate,DocxField} from '../src/docx';
test('PDF lightweight layout never contains source or field content and restores only exact source',async()=>{
 const base=new TextEncoder().encode('source document secret');
 const original={basePdf:base,schemas:[[{name:'Name',type:'text',position:{x:4,y:5},width:20,height:8,content:'secret recipient',fontSize:12,required:true}]]} as PdfTemplate;
 const signature=await pdfSignature(base), saved=pdfLayout(original,signature);
 assert.ok(!JSON.stringify(saved).includes('secret'));assert.ok(!Object.hasOwn(saved,'basePdf'));
 const target={...original,schemas:[[]]};
 const same=restorePdfLayout(saved,target,signature);
 assert.equal(same?.schemas[0][0].position.y,5);assert.equal(same?.schemas[0][0].content,'');
 assert.equal(restorePdfLayout(saved,target,await pdfSignature(new TextEncoder().encode('changed'))),null);
 assert.equal(restorePdfLayout(saved,{...target,schemas:[[],[]]},signature),null);
 assert.equal(original.schemas[0][0].content,'secret recipient');
});
test('DOCX keeps only anchors, obtains original text from verified new source',()=>{
 const field={id:'p:0:4',label:'Name',paragraphId:'p',start:0,end:4,expectedText:'abcd',fingerprint:'same',kind:'manual'} as DocxField;
 const template={fingerprint:'same',paragraphs:[{id:'p',text:'abcd secret',selectableRanges:[{start:0,end:4}]}],fields:[field],warnings:[]} as unknown as DocxTemplate;
 const saved=docxLayout(template,[field]);
 assert.ok(!JSON.stringify(saved).includes('abcd'));assert.ok(!JSON.stringify(saved).includes('secret'));
 assert.deepEqual(restoreDocxLayout(saved,template),[field]);
 assert.equal(restoreDocxLayout(saved,{...template,fingerprint:'changed'}),null);
 assert.equal(restoreDocxLayout(saved,{...template,paragraphs:[]}),null);
});
test('changed data schema drops only missing mappings and storage size is bounded',()=>{
 const rules=[{fieldId:'Name',column:'Name'},{fieldId:'Code',column:'Code'}];
 assert.deepEqual(compatibleBindings(rules,['Name','Code'],['Name','New']),[rules[0]]);
 assert.deepEqual(compatibleBindings(rules,['Code']),[rules[1]]);
 assert.throws(()=>checkLightPresetSize({body:'x'.repeat(300000)}),/256 KB/);
 checkLightPresetSize({body:'hello'});
});
