import { downloadMB } from './assets.ts';
import { ModelWorker, SmartFailure } from './client.ts';
import { Refinement, inside, sameRegion } from './refinement.ts';
import type { Backend, Crop, Prompt, Region, Selection, SmartGeometry } from './types.ts';
export type {Backend,Crop,Prompt,Region,SmartGeometry};

type Stage='idle'|'detecting'|'consent'|'loading'|'ready'|'coarse'|'refining'|'polishing'|'error';
type Status={stage:Stage; backend:Backend; progress:number; downloadMB:number; cpuNotice:boolean; message:string;
  candidates:readonly number[]; selected?:number; prompts:readonly Prompt[]; box?:Region; count:number; hasMask:boolean;
  dirty:boolean; canUndo:boolean; canRedo:boolean};
type Draft={view?:Region; prompts:readonly Prompt[]; box?:Region; candidate:number; selection?:Selection;
  result?:SmartGeometry; candidates:readonly number[]; dirty:boolean};
let approved=false, cpuNoticeSeen=false, preferCpu=false;
const empty=():Draft=>({prompts:[],candidate:-1,candidates:[],dirty:false});
const initial=():Status=>({stage:'idle',backend:'wasm',progress:0,downloadMB:85,cpuNotice:false,message:'',
  candidates:[],prompts:[],count:0,hasMask:false,dirty:false,canUndo:false,canRedo:false});
function union(a:Region,b:Region):Region {
  const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);
  return {x,y,width:Math.max(a.x+a.width,b.x+b.width)-x,height:Math.max(a.y+a.height,b.y+b.height)-y};
}
async function detectBackend():Promise<Backend> {
  if(preferCpu || !('Suspending' in WebAssembly) || !('promising' in WebAssembly))return 'wasm';
  const gpu=(navigator as Navigator & {gpu?:{requestAdapter():Promise<{features:{has(s:string):boolean}}|null>}}).gpu;
  try{return (await gpu?.requestAdapter())?.features.has('shader-f16')?'webgpu':'wasm';}
  catch{return 'wasm';}
}

export class SmartSession {
  private state=initial();
  private listeners=new Set<()=>void>();
  private worker?:ModelWorker;
  private pipeline?:Refinement;
  private loaded=false;
  private generation=0;
  private revision=0;
  private queue=Promise.resolve();
  private preparing=Promise.resolve();
  private retired=Promise.resolve();
  private region?:Region;
  private crop?:Crop;
  targetId: number | null = null;
  private draft=empty();
  private past:Draft[]=[];
  private future:Draft[]=[];
  private repaint?:()=>void;
  private cpuNotice() {
    if(this.state.cpuNotice)return true;
    if(cpuNoticeSeen)return false;
    cpuNoticeSeen=true;
    return true;
  }
  snapshot=()=>this.state;
  subscribe=(callback:()=>void)=>{this.listeners.add(callback);return ()=>{this.listeners.delete(callback);};};
  private update(change:Partial<Status>) {
    this.state={...this.state,...change};
    for(const cb of this.listeners)cb();
    this.repaint?.();
  }
  private publish(change:Partial<Status>={}) {
    const d=this.draft;
    this.update({prompts:d.prompts,box:d.box,candidates:d.candidates,selected:d.result?.candidate,
      count:d.prompts.length+Number(!!d.box),dirty:d.dirty,hasMask:!!d.result?.rings.length,
      canUndo:!!this.past.length,canRedo:!!this.future.length,...change});
  }
  start(repaint?:()=>void) {
    this.repaint=repaint;
    if(this.state.stage!=='idle')return;
    const generation=++this.generation;
    this.update({stage:'detecting'});
    this.preparing=detectBackend().then(async backend=>{
      if(generation!==this.generation)return;
      this.update({backend,downloadMB:downloadMB(backend),cpuNotice:backend==='wasm'&&this.cpuNotice(),
        stage:approved?'loading':'consent'});
      if(approved)await this.boot(backend);
    });
  }
  confirmDownload() {
    if(this.state.stage!=='consent')return;
    approved=true;
    this.preparing=this.boot(this.state.backend);
  }
  dismissCpuNotice() { this.update({cpuNotice:false}); }
  retry() {
    if(!approved || this.state.stage!=='error')return;
    if(this.loaded)this.schedule();
    else this.preparing=this.boot(this.state.backend);
  }
  private retire(graceful=false) {
    if(graceful && this.worker && this.loaded && this.state.stage==='ready')this.retired=this.worker.close();
    else this.worker?.terminate();
    this.worker=undefined; this.loaded=false; this.pipeline=undefined;
  }
  private fail(error:unknown) {
    this.update({stage:'error',message:error instanceof SmartFailure ? error.message : '智能识别未完成，请重试。'});
  }
  private recover(backend:Backend,error:unknown) {
    this.retire();
    if(backend==='webgpu' && !(error instanceof SmartFailure && error.kind==='download')) {
      preferCpu=true;
      this.preparing=this.boot('wasm');
    } else this.fail(error);
  }
  private async boot(backend:Backend) {
    const id=++this.generation;
    this.retire();
    this.update({stage:'loading',backend,downloadMB:downloadMB(backend),progress:0,message:'',
      cpuNotice:backend==='wasm'&&this.cpuNotice()});
    try {
      await this.retired;
      if(id!==this.generation)return;
      const worker=new ModelWorker(value=>{if(id===this.generation)this.update({progress:value});},
        ()=>{if(id===this.generation)this.recover(backend,new SmartFailure('device','设备中断，请重试。'));});
      this.worker=worker;
      await worker.request({type:'init',backend});
      if(id!==this.generation || worker!==this.worker)return;
      this.loaded=true;
      this.update({stage:'ready',progress:1});
      if(this.draft.dirty && !this.draft.result)this.schedule();
    } catch(error) {if(id===this.generation && this.state.stage!=='error')this.recover(backend,error);}
  }
  stop() {
    this.repaint=undefined; this.generation++; this.revision++;
    this.retire(true); this.queue=this.preparing=Promise.resolve();
    this.region=undefined;this.crop=undefined;this.targetId=null;this.draft=empty();this.past=[];this.future=[];
    this.update(initial());
  }
  observe(region:Region,crop:Crop) {this.region=region; this.crop=crop;}
  current() {return this.draft.result??null;}
  edit(component:SmartGeometry & {id:number}) {
    this.targetId=component.id;
    this.revision++;this.past=[];this.future=[];
    this.draft={view:component.view,prompts:component.prompts,box:component.box,candidate:component.candidate,
      selection:component.selection,result:component,candidates:component.candidateOrder??[0,1,2],dirty:false};
    this.publish(this.loaded?{stage:'ready',message:''}:{});
  }
  clear() {
    this.targetId=null;
    this.revision++; this.draft=empty(); this.past=[];this.future=[];
    this.publish(this.loaded?{stage:'ready',message:''}:{});
  }
  clearDraft() {
    if(this.draft.prompts.length || this.draft.box)this.change(empty());
  }
  private change(next:Draft) {
    this.past=[...this.past.slice(-49),this.draft]; this.future=[];this.draft=next;
    this.schedule();
  }
  pick([x,y]:readonly number[],positive=true,region=this.region) {
    if(!this.loaded || !region || (!positive && !this.draft.prompts.length && !this.draft.box))return;
    const d=this.draft,p={x,y,positive};
    const view=d.view && !inside(p,d.view)?union(d.view,region):d.view??region;
    this.change({...d,view,prompts:[...d.prompts,p],box:d.box && positive && !inside(p,d.box)?undefined:d.box,
      selection:sameRegion(d.view,view)?d.selection:undefined,result:undefined,candidates:[],dirty:true});
  }
  box(box:Region,view=this.region) {
    if(!this.loaded || !view || box.width<1 || box.height<1)return;
    this.change({...empty(),view:union(view,box),box,dirty:true});
  }
  selectCandidate(candidate:number) {
    if(!this.loaded || !this.draft.candidates.includes(candidate) || candidate===this.state.selected)return;
    this.change({...this.draft,candidate,result:undefined,dirty:true});
  }
  undo() {
    const previous=this.past.pop();
    if(!previous)return;
    this.future.push(this.draft);this.draft=previous;this.schedule();
  }
  redo() {
    const next=this.future.pop();
    if(!next)return;
    this.past.push(this.draft);this.draft=next;this.schedule();
  }
  private schedule() {
    const rev=++this.revision,id=this.generation,d=this.draft;
    const current=()=>rev===this.revision && id===this.generation;
    if(d.result || (!d.prompts.length && !d.box)) {this.publish(this.loaded?{stage:'ready',message:''}:{});return;}
    if(!this.loaded || !this.worker || !this.crop || !d.view) {this.publish();return;}
    const crop=this.crop,view=d.view,worker=this.worker;
    this.publish({stage:'coarse',message:''});
    this.queue=this.queue.then(async()=>{
      if(!current())return;
      if(!this.pipeline || !sameRegion(this.pipeline.view,view)) {
        this.pipeline=new Refinement(view,crop,worker.request,stage=>{if(this.loaded && worker===this.worker)this.update({stage});});
      }
      const result=await this.pipeline.run(d.prompts,d.box,d.candidate,current,d.selection);
      if(!current())return;
      const candidates=result.scores.map((score,i)=>({score,i})).sort((a,b)=>b.score-a.score).map(c=>c.i);
      const geometry:SmartGeometry={tool:'smart',rings:result.rings,prompts:d.prompts,box:d.box,view,candidate:result.selected,
        candidateOrder:candidates,selection:result.selection};
      d.result=geometry;d.candidates=candidates;d.selection=result.selection;
      this.publish({stage:'ready',message:result.rings.length?'':'当前候选为空，可补点或更换候选。'});
    }).catch(error=>{
      if(!current() || worker!==this.worker)return;
      if(this.state.backend==='webgpu' && error instanceof SmartFailure && error.kind==='inference')
        this.recover('webgpu',error);
      else this.fail(error);
    });
  }
  async settled():Promise<void> {
    // Device loss can replace both promises while an encoder or decoder is running.
    for (;;) {
      const init=this.preparing,job=this.queue;
      await Promise.all([init,job]);
      if(init===this.preparing && job===this.queue)break;
    }
    if(this.state.stage==='error' && this.draft.dirty)throw Error(this.state.message);
  }
  async finish():Promise<SmartGeometry|null> {
    const rev=this.revision;
    await this.settled();
    if(rev!==this.revision)return null;
    const result=this.draft.dirty && this.draft.result?.rings.length?this.draft.result:null;
    this.clear();
    return result;
  }
}
