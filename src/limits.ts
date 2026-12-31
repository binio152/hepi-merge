/** Conservative device profile. Narrow/touch-first devices retain the smaller allowance. */
export const MIB=1024*1024;
export const DESKTOP_BATCH_BYTES=128*MIB;
export const MOBILE_BATCH_BYTES=64*MIB;
export const PROVIDER_WARNING_RAW_BYTES=18*MIB;
export function batchBudget(mobile:boolean){return mobile?MOBILE_BATCH_BYTES:DESKTOP_BATCH_BYTES}
export function deviceBatchBudget(){
 return batchBudget(typeof window!=='undefined' && (window.matchMedia('(max-width: 640px)').matches || window.matchMedia('(pointer: coarse) and (hover: none)').matches));
}
export function sourceBudgetLimit(limit=DESKTOP_BATCH_BYTES){
 if(!Number.isSafeInteger(limit)||limit<0||limit>DESKTOP_BATCH_BYTES)throw Error('Giới hạn nguồn không hợp lệ.');
 return limit;
}
export function assertSourceBudget(bytes:number,limit=DESKTOP_BATCH_BYTES){
 if(!Number.isSafeInteger(bytes)||bytes<0||bytes>sourceBudgetLimit(limit))throw Error('Tổng mẫu và đính kèm vượt '+Math.floor(limit/MIB)+' MiB. Chia dự án nhỏ hơn.');
}

export const LIGHT_PART_BYTES=32*MIB;
export const DESKTOP_SINGLE_PART_BYTES=64*MIB;
/** The exception only applies to one indivisible recipient bundle on desktop. */
export function stagePayloadBudget(deviceBudget:number,recipientCount:number){
 return deviceBudget===DESKTOP_BATCH_BYTES&&recipientCount===1?DESKTOP_SINGLE_PART_BYTES:LIGHT_PART_BYTES;
}
export function storedPartZipBudget(recipientCount:number){
 return stagePayloadBudget(DESKTOP_BATCH_BYTES,recipientCount)+2*MIB;
}
/** Indicative estimate only: no parsing, encoding or loading new bytes. */
export function outputPartitionHint(documentBytes:number,extraByRow:readonly number[],email:boolean,emlOnly:boolean,deviceBudget:number,memoryGiB?:number){
 const rowBytes=extraByRow.map(extra=>{
  const docs=Math.max(64*1024,documentBytes);
  return (email&&emlOnly?0:docs)+(email?Math.ceil((docs+extra)*1.38)+4096:0);
 });
 const total=rowBytes.reduce((sum,n)=>sum+n,0),largest=rowBytes.reduce((max,n)=>Math.max(max,n),0);
 const byteSafeSize=Math.max(1,Math.min(10,Math.floor(LIGHT_PART_BYTES*0.85/Math.max(largest,1))));
 const memoryLimit=typeof memoryGiB==='number'&&Number.isFinite(memoryGiB)&&memoryGiB>=8?10:typeof memoryGiB==='number'&&Number.isFinite(memoryGiB)&&memoryGiB>4?5:3;
 const suggestedSize=Math.min(byteSafeSize,memoryLimit);
 return {total,largest,suggestedSize,byteSafeSize,splitRecommended:total>=deviceBudget*0.85,oneTooLarge:largest>stagePayloadBudget(deviceBudget,1)};
}

export function clampStageSize(requested:number,maximum:number):number{
 if(!Number.isInteger(maximum)||maximum<1||maximum>10)throw Error('Giới hạn hồ sơ mỗi ZIP không hợp lệ.');
 return Number.isInteger(requested)&&requested>0?Math.min(requested,maximum):maximum;
}
export function parseStageInput(value:string,maximum=10):number|null{
 if(!/^([1-9]|10)$/.test(value.trim()))return null;
 const parsed=Number(value);return parsed<=maximum?parsed:null;
}
export function partitionCounts(total:number,maxPerZip:number):number[]{
 if(!Number.isSafeInteger(total)||total<0||total>20000||!Number.isInteger(maxPerZip)||maxPerZip<1||maxPerZip>10)throw Error('Số hồ sơ hoặc kích thước phần không hợp lệ.');
 const full=Math.floor(total/maxPerZip),tail=total%maxPerZip;
 return [...Array(full).fill(maxPerZip),...(tail?[tail]:[])];
}
export function shrinkStageSize(size:number):number|null{return Number.isInteger(size)&&size>1&&size<=10?Math.floor(size/2):null;}
