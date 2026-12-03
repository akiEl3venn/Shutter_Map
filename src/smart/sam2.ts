import type { InferenceSession, Tensor } from 'onnxruntime-web';

import { assetRoots, assetReader, DownloadError } from './assets.ts';
import type { Slot, Backend, Prompt as Point, Region as Box } from './types.ts';

type View = { embeddings: InferenceSession.ReturnType; width: number; height: number };
const resolution = 1024;
const means = [0.485, 0.456, 0.406], deviations = [0.229, 0.224, 0.225];

// Both passes sample a 1024-square RGB crop in the oriented original.
function imageTensor(image: ImageData) {
  const pixels = resolution * resolution;
  const values = new Float32Array(3 * pixels);
  for (let c = 0; c < 3; c++) for (let i = 0; i < pixels; i++) {
    values[c * pixels + i] = (image.data[4 * i + c] / 255 - means[c]) / deviations[c];
  }
  return values;
}

function maskFromLogits(tensor: Tensor, candidate: number, width: number, height: number) {
  const [, , count, rows, columns] = tensor.dims;
  if (count !== 3 || rows !== 256 || columns !== 256) throw new Error('模型返回了未知的遮罩形状。');
  const values = tensor.data as Float32Array;
  const offset = candidate * rows * columns;
  const mask = new Uint8Array(width * height);
  const left = new Uint16Array(width), right = new Uint16Array(width), wx = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const sx = Math.max(0, Math.min(columns - 1, (x + 0.5) * columns / width - 0.5));
    left[x] = Math.floor(sx);
    right[x] = Math.min(left[x] + 1, columns - 1);
    wx[x] = sx - left[x];
  }
  for (let y = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(rows - 1, (y + 0.5) * rows / height - 0.5));
    const top = offset + Math.floor(sy) * columns;
    const bottom = Math.min(top + columns, offset + (rows - 1) * columns);
    const wy = sy - Math.floor(sy);
    for (let x = 0; x < width; x++) {
      const a = values[top + left[x]], b = values[bottom + left[x]];
      const upper = a + (values[top + right[x]] - a) * wx[x];
      const lower = b + (values[bottom + right[x]] - b) * wx[x];
      mask[y * width + x] = upper + (lower - upper) * wy > 0 ? 255 : 0;
    }
  }
  // ORT owns the output tensor. Keep only this candidate's 256-square logits after disposal.
  return { mask, softLogits: values.slice(offset, offset + rows * columns) };
}


export async function createSam2(backend: Backend, progress: (value:number)=>void, lost: ()=>void) {
  const gpu = backend === 'webgpu';
  const { runtime, models } = assetRoots();
  const entry = runtime + (gpu ? 'ort.jspi.min.mjs' : 'ort.wasm.min.mjs');
  let ort: typeof import('onnxruntime-web');
  try { ort = await import(/* @vite-ignore */ entry); }
  catch { throw new DownloadError('无法读取同源模型运行库。'); }
  const precision = gpu ? 'fp16' : 'quantized';
  const read = assetReader(backend, progress);
  ort.env.logLevel = 'fatal';
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = runtime;
  const wasmFile = 'ort-wasm-simd-threaded' + (gpu ? '.jspi' : '') + '.wasm';
  ort.env.wasm.wasmBinary = await read(runtime, wasmFile);
  async function load(name: string) {
    const file = name + '_' + precision + '.onnx';
    const graph = await read(models, file);
    const data = await read(models, file + '_data');
    return ort.InferenceSession.create(graph, {
      logSeverityLevel: 4, executionProviders:[backend], externalData:[{path:file+'_data',data}],
    });
  }
  const encoder = await load('vision_encoder');
  if (gpu) {
    const device = await ort.env.webgpu.device;
    if (!device) {
      await encoder.release();
      throw Error('GPU 会话未建立。');
    }
    void device.lost.then(lost);
  }
  let decoder: InferenceSession;
  try { decoder = await load('prompt_encoder_mask_decoder'); }
  catch (error) { await encoder.release(); throw error; }
  const views = new Map<Slot, View>();
  function clear(slot: Slot) {
    const old = views.get(slot);
    if (old) for (const tensor of Object.values(old.embeddings)) tensor.dispose();
    views.delete(slot);
  }
  return {
    async encode(image: ImageData, slot: Slot = 'view') {
      clear(slot);
      const tensor = new ort.Tensor('float32', imageTensor(image), [1, 3, resolution, resolution]);
      try {
        const embeddings = await encoder.run({ pixel_values: tensor }, {logSeverityLevel:4});
        views.set(slot, { embeddings, width: image.width, height: image.height });
      } finally { tensor.dispose(); }
    },
    async predict(points: Point[], box?: Box, candidate?: number, slot: Slot = 'view') {
      const view = views.get(slot);
      if (!view || (!points.length && !box)) throw new Error('请先选择视图和提示。');
      const { width, height, embeddings } = view;
      const sx = resolution / width, sy = resolution / height;
      const coords = new Float32Array(2 * points.length), labels = new BigInt64Array(points.length);
      for (const [i, p] of points.entries()) {
        coords[2 * i] = p.x * sx;
        coords[2 * i + 1] = p.y * sy;
        labels[i] = p.positive ? 1n : 0n;
      }
      const boxes = box ? [box.x * sx, box.y * sy, (box.x + box.width) * sx, (box.y + box.height) * sy] : [];
      const prompts = {
        input_points: new ort.Tensor('float32', coords, [1, 1, points.length, 2]),
        input_labels: new ort.Tensor('int64', labels, [1, 1, points.length]),
        input_boxes: new ort.Tensor('float32', Float32Array.from(boxes), [1, box ? 1 : 0, 4]),
      };
      let output: InferenceSession.ReturnType | undefined;
      try {
        output = await decoder.run({ ...embeddings, ...prompts }, ['iou_scores', 'pred_masks'], {logSeverityLevel:4});
        const scores = Array.from(output.iou_scores.data as Float32Array);
        if (scores.length !== 3 || !scores.every(Number.isFinite)) throw new Error('候选得分无效。');
        const selected = candidate ?? scores.indexOf(Math.max(...scores));
        if (!Number.isInteger(selected) || selected < 0 || selected >= scores.length) throw new Error('候选编号无效。');
        return { ...maskFromLogits(output.pred_masks, selected, width, height), width, height, scores, selected };
      } finally {
        for (const tensor of Object.values(prompts)) tensor.dispose();
        if (output) for (const tensor of Object.values(output)) tensor.dispose();
      }
    },
    async close() {
      clear('view'); clear('crop');
      await Promise.all([encoder.release(), decoder.release()]);
    },
  };
}
