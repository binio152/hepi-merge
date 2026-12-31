import type {DataSet} from './contracts';
export function appendDraftRow(data:DataSet,id:string):DataSet{
 if(data.rows.length>=20000||(data.rows.length+1)*data.columns.length>1000000)throw Error('Đã đạt giới hạn số ô hoặc hàng.');
 if(!id||data.rows.some(r=>r.id===id))throw Error('ID hồ sơ mới trùng hoặc rỗng.');
 const values=Object.assign(Object.create(null),Object.fromEntries(data.columns.map(c=>[c,''])));
 return {...data,rows:[...data.rows,{id,values}]};
}
export function removeDraftRow(data:DataSet,id:string):DataSet{
 if(!data.rows.some(r=>r.id===id))throw Error('Không tìm thấy hồ sơ.');
 return {...data,rows:data.rows.filter(r=>r.id!==id)};
}
