import type { Backend } from './types.ts';

export class DownloadError extends Error {}

export function assetRoots() {
  const base = new URL(import.meta.env.BASE_URL, self.location.origin);
  const runtime = new URL('runtime/ort-1.31.1/', base).href;
  const root = new URL(import.meta.env.VITE_MODELS_URL || 'models/', base);
  if (root.origin !== self.location.origin || root.username || root.password || root.search || root.hash)
    throw new DownloadError('请将模型地址配置为同源目录。');
  const dir = root.href.replace(/\/+$/, '') + '/';
  const models = dir.endsWith('/sam2.1-hiera-base-plus/') ? dir : dir + 'sam2.1-hiera-base-plus/';
  return { runtime, models };
}

// The pinned graph export and its external weights are immutable. Cache only these
// allowlisted model/runtime files. No inference inputs enter this layer.
const sizes:Record<string,number> = {
  'ort-wasm-simd-threaded.jspi.wasm':17920659, 'ort-wasm-simd-threaded.wasm':14848852,
  'vision_encoder_fp16.onnx':643078, 'vision_encoder_fp16.onnx_data':152780640,
  'prompt_encoder_mask_decoder_fp16.onnx':229799, 'prompt_encoder_mask_decoder_fp16.onnx_data':10454016,
  'vision_encoder_quantized.onnx':861193, 'vision_encoder_quantized.onnx_data':98862416,
  'prompt_encoder_mask_decoder_quantized.onnx':290416, 'prompt_encoder_mask_decoder_quantized.onnx_data':8662016,
};
const backendBytes = (backend:Backend) => Object.entries(sizes).filter(([name]) =>
  backend === 'webgpu' ? /jspi|fp16/.test(name) : !/jspi|fp16/.test(name)).reduce((n,[,size])=>n+size,0);
/** First-use download as served: the weights are not compressible in transit, so show raw bytes. */
export const downloadMB = (backend:Backend) => Math.round(backendBytes(backend) / 1_000_000);
export function assetReader(backend:Backend, progress:(value:number)=>void) {
  const total = backendBytes(backend);
  let bytes = 0, percent = -1;
  const cache = (async()=>{
    try { return await self.caches?.open('shutter-base-plus-ort-1.31.1-v1'); }
    catch { return undefined; }
  })();
  return async (dir:string,file:string):Promise<Uint8Array<ArrayBuffer>> => {
    const url = dir + file, size = sizes[file];
    if (!size) throw new DownloadError('模型资源名称无效。');
    const store = await cache;
    try {
      const cached = await store?.match(url).catch(()=>undefined);
      const response = cached ?? await fetch(url, {mode:'same-origin',redirect:'error'});
      if (!response.ok || !response.body) throw Error();
      const reader = response.body.getReader(), data = new Uint8Array(size);
      let offset = 0;
      try {
        for (;;) {
          const {value,done} = await reader.read();
          if (done) break;
          if (offset + value.length > size) throw Error();
          data.set(value,offset); offset += value.length;
          const next = Math.floor(100 * (bytes + offset) / total);
          if (next !== percent) { percent=next; progress(next/100); }
        }
      } finally { reader.releaseLock(); }
      if (offset !== size) throw Error();
      bytes += size;
      if (!cached && store) await store.put(url,new Response(data)).catch(()=>{});
      return data;
    } catch {
      await store?.delete(url).catch(()=>{});
      throw new DownloadError('模型文件下载失败或不完整，请检查连接后重试。');
    }
  };
}
