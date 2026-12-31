import {PDFDocument,degrees,rgb,StandardFonts} from '@pdfme/pdf-lib';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createPdfTemplate} from '../src/pdf/engine';
const d=await PDFDocument.create();
const font=await d.embedFont(StandardFonts.Helvetica);
for(const rotation of [0,90,180,270]){
 const page=d.addPage([300,500]); page.setRotation(degrees(rotation));
 page.drawText('TOP LEFT '+rotation,{x:20,y:460,size:18,font});
 page.drawRectangle({x:9,y:12,width:60,height:40,color:rgb(.7,.15,.2)});
 page.drawRectangle({x:240,y:310,width:30,height:80,color:rgb(.1,.5,.6)});
}
const source=await d.save(), normalized=await createPdfTemplate(source);
const dir=mkdtempSync(join(tmpdir(),'pdf-orientation-'));
try {
 const a=join(dir,'source.pdf'),b=join(dir,'normalized.pdf');writeFileSync(a,source);writeFileSync(b,normalized.basePdf as Uint8Array);
 execFileSync('pdftoppm',['-r','72','-png',a,join(dir,'source')]);
 execFileSync('pdftoppm',['-r','72','-png',b,join(dir,'normalized')]);
 const script = `from PIL import Image,ImageChops
import sys
from pathlib import Path
for i in range(1,5):
 x=Image.open(Path(sys.argv[1])/f'source-{i}.png').convert('RGB')
 y=Image.open(Path(sys.argv[1])/f'normalized-{i}.png').convert('RGB')
 assert x.size==y.size,(i,x.size,y.size)
 diff=ImageChops.difference(x,y)
 data=list(diff.getdata())
 changed=sum(1 for p in data if max(p)>12)
 assert changed/len(data)<.002,(i,changed,len(data))
 print(f'rotation {(i-1)*90}: {x.size} changed={changed}/{len(data)}')`;
 console.log(execFileSync('python',['-c',script,dir],{encoding:'utf8'}));
}finally{rmSync(dir,{recursive:true,force:true});}
