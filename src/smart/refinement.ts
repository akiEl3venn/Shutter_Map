import type { Crop, Prompt, Region, Prediction, Request, Slot, Selection } from './types.ts';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const sameRegion = (a: Region | undefined, b: Region) => !!a && a.x === b.x && a.y === b.y &&
  a.width === b.width && a.height === b.height;
export const inside = (p: { x: number; y: number }, r: Region) => p.x >= r.x && p.y >= r.y &&
  p.x < r.x + r.width && p.y < r.y + r.height;
export function toModelPoint(p:{x:number;y:number}, region:Region) {
  return {x:(p.x-region.x)*1024/region.width,y:(p.y-region.y)*1024/region.height};
}
export function toOriginalPoint(p:{x:number;y:number},region:Region) {
  return {x:region.x+p.x*region.width/1024,y:region.y+p.y*region.height/1024};
}
function check(current?: () => boolean) {
  if (current && !current()) throw new DOMException('Selection changed', 'AbortError');
}

function bounds(p: Prediction & {region:Region}): Region | undefined {
  const { mask, width, height, region } = p;
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    let first = -1, last = -1;
    for (let x = 0; x < width; x++) if (mask[y * width + x]) {
      if (first < 0) first = x;
      last = x;
    }
    if (first < 0) continue;
    left = Math.min(left, first); right = Math.max(right, last);
    top = Math.min(top, y); bottom = y;
  }
  if (right < 0) return;
  const sx = region.width / width, sy = region.height / height;
  return { x: region.x + left * sx, y: region.y + top * sy,
    width: (right + 1 - left) * sx, height: (bottom + 1 - top) * sy };
}

/** ImageBitmap creation is the only operation on the page thread. All model
 * tensors, coarse masks, original-pixel filtering and tracing use the worker. */
export class Refinement {
  readonly view:Region;
  private readonly crop:Crop;
  private readonly request:Request;
  private readonly stage:(value:'coarse'|'refining'|'polishing')=>void;
  private encoded:Partial<Record<Slot,Region>>={};
  constructor(view:Region,crop:Crop,request:Request,stage:(value:'coarse'|'refining'|'polishing')=>void) {
    this.view=view; this.crop=crop; this.request=request; this.stage=stage;
  }
  private async encode(region:Region,slot:Slot,current:()=>boolean) {
    if (sameRegion(this.encoded[slot],region)) return;
    const bitmap=await this.crop(region,1024,1024);
    if (!current()) { bitmap.close(); check(current); }
    delete this.encoded[slot];
    await this.request({type:'encode',slot,bitmap},[bitmap]);
    this.encoded[slot]=region;
    check(current);
  }
  private async predict(region:Region,slot:Slot,points:readonly Prompt[],box?:Region,candidate?:number) {
    const sx=1024/region.width, sy=1024/region.height;
    const local=points.filter(p=>inside(p,region)).map(p=>({...toModelPoint(p,region),positive:p.positive}));
    const hint=box && {...toModelPoint(box,region),width:box.width*sx,height:box.height*sy};
    const reply=await this.request({type:'predict',slot,points:local,box:hint,candidate});
    if (!reply.mask || !reply.softLogits || !reply.width || !reply.height || !reply.scores || reply.selected===undefined)
      throw Error('模型没有返回有效的候选。');
    return {...reply,mask:reply.mask,softLogits:reply.softLogits,width:reply.width,height:reply.height,
      selected:reply.selected,scores:reply.scores,region};
  }
  async run(points:readonly Prompt[],box:Region|undefined,candidate:number,current:()=>boolean,previous?:Selection) {
    const chosen=candidate<0 ? undefined : candidate;
    check(current);
    let target:Selection|undefined=box && points.every(p=>!p.positive || inside(p,box)) ? {region:box,hint:box,slot:'crop'} : undefined;
    let pass:Awaited<ReturnType<Refinement['predict']>>|undefined;
    if (!target && previous && points.every(p=>!p.positive || inside(p,previous.region))) {
      target={...previous,hint:previous.hint}; // Correct an existing selection with the cached embedding.
    }
    if (!target) {
      this.stage('coarse');
      await this.encode(this.view,'view',current);
      pass=await this.predict(this.view,'view',points);
      check(current);
      const hint=bounds(pass);
      const region=hint && refinementCrop(hint,this.view,[...points]);
      if (region && region.width*region.height <= .7*this.view.width*this.view.height) {
        target={region,hint,slot:'crop'}; pass=undefined;
      } else {
        target={region:this.view,hint:undefined,slot:'view'};
        if (chosen!==undefined && chosen!==pass.selected) pass=undefined;
      }
    }
    if (!pass) {
      this.stage(target.slot==='crop'?'refining':'coarse');
      await this.encode(target.region,target.slot,current);
      pass=await this.predict(target.region,target.slot,points,target.hint,chosen);
      check(current);
    }
    this.stage('polishing');
    const region=target.region;
    const bitmap=await this.crop(region,Math.round(region.width),Math.round(region.height));
    if (!current()) {bitmap.close(); check(current);}
    const {softLogits,scores,selected}=pass;
    const {rings}=await this.request({type:'polish',region,bitmap,softLogits},[bitmap,softLogits.buffer as ArrayBuffer]);
    check(current);
    if (!rings) throw Error('原图边缘修整失败。');
    return {rings,scores,selected,selection:target};
  }
}

function cropAxis(start: number, size: number, viewStart: number, viewSize: number) {
  const length = Math.min(viewSize, Math.max(128, Math.ceil(size * 1.3)));
  return { start: clamp(Math.floor(start + (size - length) / 2), viewStart, viewStart + viewSize - length), length };
}

function refinementCrop(box: Region, view: Region, points: Prompt[]) {
  let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height;
  // If the first pass missed a positive, keep that cue available in the second pass.
  for (const p of points) if (p.positive) {
    left = Math.min(left, p.x); top = Math.min(top, p.y);
    right = Math.max(right, p.x + 1); bottom = Math.max(bottom, p.y + 1);
  }
  const x = cropAxis(left, right - left, view.x, view.width);
  const y = cropAxis(top, bottom - top, view.y, view.height);
  return { x: x.start, y: y.start, width: x.length, height: y.length };
}
