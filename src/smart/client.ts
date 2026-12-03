import type { Reply, Request } from './types.ts';

export class SmartFailure extends Error {
  readonly kind:string;
  constructor(kind:string,message:string) { super(message); this.kind=kind; }
}
export class ModelWorker {
  private readonly worker=new Worker(new URL('./worker.ts',import.meta.url),{type:'module'});
  private calls=new Map<number,{resolve:(r:Reply)=>void;reject:(e:Error)=>void}>();
  private id=0;
  private closed=false;
  constructor(progress:(v:number)=>void,failure:()=>void) {
    this.worker.onmessage=({data}:MessageEvent<Reply & {progress?:number;lost?:boolean}>)=>{
      if (this.closed) return;
      if (data.progress!==undefined) { progress(data.progress); return; }
      if (data.lost) { failure(); return; }
      const call=this.calls.get(data.id);
      this.calls.delete(data.id);
      if (data.ok) call?.resolve(data);
      else call?.reject(new SmartFailure(data.kind??'inference',data.error??'智能识别失败。'));
    };
    this.worker.onerror=event=>{event.preventDefault(); if(!this.closed)failure();};
  }
  request:Request=(message,transfer=[])=>new Promise((resolve,reject)=>{
    if (this.closed) {reject(new DOMException('Session closed','AbortError'));return;}
    const id=++this.id;
    this.calls.set(id,{resolve,reject});
    try { this.worker.postMessage({...message,id},transfer); }
    catch (err) {this.calls.delete(id); reject(err);}
  });
  close() {
    const deadline=window.setTimeout(()=>this.terminate(),1500);
    return this.request({type:'release'}).then(()=>{},()=>{}).finally(()=>{
      window.clearTimeout(deadline);
      this.terminate();
    });
  }
  terminate() {
    if(this.closed)return;
    this.closed=true; this.worker.terminate();
    for (const call of this.calls.values()) call.reject(new DOMException('Session closed','AbortError'));
    this.calls.clear();
  }
}
