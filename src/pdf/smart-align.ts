export type AlignRect={x:number;y:number;width:number;height:number;rotate?:number};
export function nearestAlignment(moving:AlignRect,others:readonly AlignRect[],threshold:number){
 let dx=Infinity,dy=Infinity,gx:number|undefined,gy:number|undefined;
 if(moving.rotate||!Number.isFinite(threshold)||threshold<=0)return {dx:0,dy:0,gx,gy};
 const edges=(start:number,size:number)=>[start,start+size/2,start+size];
 for(const other of others){
  if(other.rotate)continue;
  for(const a of edges(moving.x,moving.width))for(const b of edges(other.x,other.width))if(Math.abs(b-a)<Math.abs(dx)){dx=b-a;gx=b}
  for(const a of edges(moving.y,moving.height))for(const b of edges(other.y,other.height))if(Math.abs(b-a)<Math.abs(dy)){dy=b-a;gy=b}
 }
 return {dx:Math.abs(dx)<=threshold?dx:0,dy:Math.abs(dy)<=threshold?dy:0,gx:Math.abs(dx)<=threshold?gx:undefined,gy:Math.abs(dy)<=threshold?gy:undefined};
}
