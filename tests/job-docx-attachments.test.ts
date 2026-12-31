import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import PostalMime from 'postal-mime';
import { packageBatch } from '../src/batch';
import { readDocxTemplate } from '../src/docx';
import { runDocxJob, preflightDocxJob, type DocxJobOptions } from '../src/docx/job';

const source = zipSync({
  '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
  'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Họ tên: {name}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'),
});

async function docxJob(): Promise<DocxJobOptions> {
  const template = await readDocxTemplate(source);
  return {
    data: {
      sourceName: 'synthetic.csv', sheetName: 'Data', columns: ['Name','Email'], warnings: [],
      rows: [
        { id: 'r1', values: { Name: 'Nguyễn An', Email: 'an@example.invalid' } },
        { id: 'r2', values: { Name: 'Trần Bình', Email: 'binh@example.invalid' } },
      ],
    },
    sourceBytes: source, template, fields: template.fields,
    bindings: template.fields.map(field => ({ fieldId: field.id, column: 'Name' })),
    filenameColumn: 'Name',
    email: {
      recipientColumn: 'Email', subjectTemplate: 'Hồ sơ {Name}', bodyTemplate: 'Xin chào {Name}',
      attachmentRules: [
        { id: 'all', scope: 'all', files: [{ filename: 'Common.txt', mimeType: 'text/plain', bytes: strToU8('Tệp chung') }] },
        { id: 'r2', scope: 'selected', rowIds: ['r2'], files: [{ filename: 'Group.txt', mimeType: 'text/plain', bytes: strToU8('Tệp riêng') }] },
      ],
    },
  };
}
test('DOCX supports common/group rules and default standalone output; EML-only excludes DOCX from ZIP', async () => {
  const options = await docxJob();
  assert.equal((await preflightDocxJob(options)).valid, true);
  const both = await runDocxJob(options);
  assert.equal(both.succeeded, 2);
  for (const row of both.results) {
    assert.equal(row.emlOnly, undefined);
    assert.equal(row.documents.length, 1);
    const parsed = await PostalMime.parse(row.eml!.bytes);
    assert.equal(parsed.attachments.length, row.id === 'r2' ? 3 : 2);
    assert.deepEqual(new Uint8Array(parsed.attachments[0].content as ArrayBuffer), row.documents[0].bytes);
    assert.equal(parsed.attachments[1].filename, 'Common.txt');
    assert.equal(strFromU8(new Uint8Array(parsed.attachments[1].content as ArrayBuffer)), 'Tệp chung');
    if (row.id === 'r2') {
      assert.equal(parsed.attachments[2].filename, 'Group.txt');
      assert.equal(strFromU8(new Uint8Array(parsed.attachments[2].content as ArrayBuffer)), 'Tệp riêng');
    }
  }
  const firstZip = unzipSync(packageBatch(both));
  assert.equal(Object.keys(firstZip).filter(name => name.endsWith('.docx')).length, 2);
  options.email!.documentsOutput = 'eml-only';
  const only = await runDocxJob(options);
  assert.equal(only.succeeded, 2);
  for (const row of only.results) {
    assert.equal(row.emlOnly, true);
    assert.equal(row.documents.length, 0);
    const parsed = await PostalMime.parse(row.eml!.bytes);
    const doc = await readDocxTemplate(new Uint8Array(parsed.attachments[0].content as ArrayBuffer));
    const expected = options.data.rows.find(item => item.id === row.id)!;
    assert.equal(doc.paragraphs[0].text, `Họ tên: ${expected.values.Name}`);
  }
  const secondZip = unzipSync(packageBatch(only));
  assert.equal(Object.keys(secondZip).filter(name => name.endsWith('.docx')).length, 0);
  assert.equal(Object.keys(secondZip).filter(name => name.endsWith('.eml')).length, 2);
});
