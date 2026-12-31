import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as XLSX from 'xlsx';
import {openDataSource,parseData} from '../src/batch';
function fixture(){
 const w=XLSX.utils.book_new(),one=XLSX.utils.aoa_to_sheet([['Other'],['1']]),two=XLSX.utils.aoa_to_sheet([]);
 XLSX.utils.sheet_add_aoa(two,[['Tên','Mã','Tên','Email','Bỏ'],['An',7,'Phòng 1','a@example.test','extra'],['Bình','00088','Phòng 2','b@example.test','extra'],['','','','','hidden-only'],['Chi','00009','Phòng 3','c@example.test','outside']],{origin:'B4'});
 two['!ref']='B4:F8';
 two.C5.z='00000';
 two.F5.f='1+1';two.F5.v=2;two.F5.t='n';two.F5.w='2';
 two.F6.f='1/0';two.F6.v=7;two.F6.t='e';two.F6.w='#DIV/0!';
 XLSX.utils.book_append_sheet(w,one,'Other');XLSX.utils.book_append_sheet(w,two,'Data');return new Uint8Array(XLSX.write(w,{type:'array',bookType:'xlsx'}));
}
test('source opened once; sheet header defaults use absolute row, selected noncontiguous columns and range preserve ID and leading zeros',()=>{
 const bytes=fixture(),source=openDataSource(bytes,'two.xlsx');
 assert.deepEqual(source.sheets,[{name:'Other',range:'A1:A2'},{name:'Data',range:'B4:F8'}]);assert.equal(source.defaultScope('Data').headerRow,4);
 const options={sheetName:'Data',range:'B4:F7',headerRow:4,columns:['C','D','E']};
 const meta=source.describe(options);assert.equal(meta.rowCount,3);assert.deepEqual(meta.columns.map(c=>c.name),['Tên','Mã','Tên (2)','Email','Bỏ']);
 const got=source.parse(options);assert.deepEqual(got.columns,['Mã','Tên (2)','Email']);assert.deepEqual(got.rows.map(r=>r.id),['S2-R5','S2-R6']);assert.equal(got.rows[0].values.Mã,'00007');assert.equal(got.rows[1].values.Mã,'00088');assert.equal(got.rows[0].values['Tên (2)'],'Phòng 1');assert.deepEqual(got.sourceColumns,['C','D','E']);
 assert.deepEqual(parseData(bytes,'two.xlsx',options),got);
});
test('formula cached/result errors retained for selected cells only; excluded source rows not imported',()=>{
 const source=openDataSource(fixture(),'two.xlsx');
 const got=source.parse({sheetName:'Data',range:'B4:F6',columns:['B','F']});
 assert.deepEqual(got.rows.map(r=>r.id),['S2-R5','S2-R6']);assert.equal(got.rows[0].values.Bỏ,'2');assert.equal(got.rows[1].values.Bỏ,'');assert.ok(got.warnings.some(w=>w.includes('công thức')));
 const clean=source.parse({sheetName:'Data',range:'B4:F6',columns:['B','C']});assert.ok(!clean.warnings.some(w=>w.includes('công thức')));
});
test('invalid range, column and header fail closed instead of silently reading old/default data',()=>{
 const source=openDataSource(fixture(),'two.xlsx'),base={sheetName:'Data',range:'B4:F6'};
 for(const opts of [{range:'A1:F6'},{range:'F6:B4'},{range:'B4:F600'},{range:'B:D'},{headerRow:3},{columns:[]},{columns:['A']},{columns:['B','B']}])assert.throws(()=>source.parse({...base,...opts}));
});
