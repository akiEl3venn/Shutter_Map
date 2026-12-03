import { createReadStream, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const runtimeDir='runtime/ort-1.31.1/';
const modelDir='models/sam2.1-hiera-base-plus/';
const runtimes=['ort.jspi.min.mjs','ort.wasm.min.mjs',...['','.jspi'].flatMap(variant=>
  ['mjs','wasm'].map(ext=>'ort-wasm-simd-threaded'+variant+'.'+ext))];

export default function smartAssets() {
  let root;
  return {
    name:'smart-mask-assets',
    configResolved(config) { root=config.root; },
    generateBundle() {
      for (const name of runtimes) this.emitFile({type:'asset',fileName:runtimeDir+name,
        source:readFileSync(resolve(root,'node_modules/onnxruntime-web/dist',name))});
      this.emitFile({type:'asset',fileName:runtimeDir+'LICENSE.txt',
        source:readFileSync(resolve(root,'data/licenses/ONNX-Runtime-LICENSE'))});
    },
    configureServer(server) {
      const files=new Map(runtimes.map(name=>['/'+runtimeDir+name,resolve(root,'node_modules/onnxruntime-web/dist',name)]));
      for(const part of ['vision_encoder','prompt_encoder_mask_decoder']) for(const bits of ['fp16','quantized'])
        for(const ext of ['onnx','onnx_data']) {
          const name=part+'_'+bits+'.'+ext;
          files.set('/'+modelDir+name,resolve(root,'data-downloads/smart-mask/sam2.1-hiera-base-plus/onnx',name));
        }
      server.middlewares.use((req,res,next)=>{
        let path;
        try {path=decodeURIComponent((req.url??'').split('?')[0]).replaceAll('\\','/');}
        catch {res.writeHead(400).end();return;}
        if (/\/(?:data-downloads\/smart-mask\/photos|artifacts\/smart-mask-evidence(?:-\d+)?|artifacts\/mask-v2-evidence)(?:\/|$)/i.test(path)) {
          res.writeHead(404).end();return;
        }
        if(!path.startsWith('/'+runtimeDir) && !path.startsWith('/'+modelDir))return next();
        const file=files.get(path);
        if (!file || !['GET','HEAD'].includes(req.method)) {res.writeHead(404).end();return;}
        let size;
        try {size=statSync(file).size;} catch {res.writeHead(404).end();return;}
        const type=path.endsWith('.mjs')?'text/javascript':path.endsWith('.wasm')?'application/wasm':'application/octet-stream';
        res.writeHead(200,{'Content-Type':type,'Content-Length':size,'Cache-Control':'private, max-age=86400'});
        if(req.method==='HEAD')res.end();
        else createReadStream(file).on('error',()=>res.destroy()).pipe(res);
      });
    },
  };
}
