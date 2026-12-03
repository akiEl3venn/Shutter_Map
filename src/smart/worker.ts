import { createSam2 } from './sam2.ts';
import { DownloadError } from './assets.ts';
import { refineOriginal } from './edge.ts';
import { trace } from './contours.ts';
import type { Backend, Prompt, Region, Slot } from './types.ts';

type Job = {id:number} & (
  {type:'init';backend:Backend} | {type:'encode';slot:Slot;bitmap:ImageBitmap} |
  {type:'predict';slot:Slot;points:Prompt[];box?:Region;candidate?:number} |
  {type:'polish';bitmap:ImageBitmap;region:Region;softLogits:Float32Array} | {type:'release'});
const scope = self as unknown as {postMessage(message:unknown, transfer?:Transferable[]):void};
let model:Awaited<ReturnType<typeof createSam2>>|undefined;
async function run(job:Job) {
  const ok=(payload:object={},transfers:Transferable[]=[])=>scope.postMessage({id:job.id,ok:true,...payload},transfers);
  try {
    if (job.type==='init') {
      model=await createSam2(job.backend,progress=>scope.postMessage({progress}),()=>scope.postMessage({lost:true}));
      ok(); return;
    }
    if (job.type==='release') { await model?.close(); model=undefined; ok(); return; }
    if (!model) throw Error('模型尚未准备好。');
    if (job.type==='encode') {
      const {width,height}=job.bitmap;
      const ctx=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
      if (!ctx) throw Error('无法创建模型画布。');
      ctx.drawImage(job.bitmap,0,0);
      await model.encode(ctx.getImageData(0,0,width,height),job.slot);
      ok();
    } else if (job.type==='predict') {
      const result=await model.predict(job.points,job.box,job.candidate,job.slot);
      ok(result,[result.mask.buffer,result.softLogits.buffer]);
    } else {
      const {mask,width,height}=refineOriginal(job.bitmap,job.softLogits);
      const rings=trace(mask,width,height,job.region);
      ok({rings},rings.map(r=>r.buffer as ArrayBuffer));
    }
  } catch (error) {
    const isDownload=error instanceof DownloadError || /failed to fetch|networkerror|dynamically imported module/i.test(String(error));
    scope.postMessage({id:job.id,ok:false,kind:isDownload?'download':job.type==='polish'?'polish':'inference',
      error:isDownload?'模型资源读取失败，请检查连接后重试。':job.type==='polish'?'原图边缘修整失败，请重试。':'智能模型运行失败，请重试。'});
  } finally {
    if ('bitmap' in job) job.bitmap.close();
  }
}
let queue=Promise.resolve();
self.onmessage=({data}:MessageEvent<Job>)=>{ queue=queue.then(()=>run(data)); };
