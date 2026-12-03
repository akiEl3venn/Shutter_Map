/// <reference lib="webworker" />
import type { MapComposition, Mask } from '../contracts.ts';
import { drawOverlay } from '../map/composite.ts';
import { maskBounds, visitMaskStrips } from '../map/mask.ts';
import { encodeImage } from './encode.ts';
import { exportFormats, type ExportFormat } from './formats.ts';

export interface ExportJob {
  photo: ImageBitmap;
  layer: ImageBitmap;
  composition: MapComposition;
  mask: Mask;
  format: ExportFormat;
}
export type ExportReply = { blob: Blob } | { failed: true };

function compose({ photo, layer, composition, mask, format }: ExportJob) {
  const { width, height } = photo;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
  if (!ctx) throw new Error('canvas-unavailable');
  // Beyond a device's canvas limit, drawing may silently do nothing.
  ctx.fillRect(width - 1, height - 1, 1, 1);
  if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) throw new Error('canvas-too-large');
  ctx.clearRect(width - 1, height - 1, 1, 1);
  if (!exportFormats[format].alpha) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(photo, 0, 0);
  drawOverlay(ctx, layer, composition, composition);
  layer.close();
  const box = maskBounds(mask, width, height);
  if (box) {
    visitMaskStrips(mask, 1, [box.x, box.y], box.width, box.height, (cut, y, rows) => {
      cut.globalCompositeOperation = 'source-in';
      cut.drawImage(photo, box.x, box.y + y, box.width, rows, 0, 0, box.width, rows);
      ctx.drawImage(cut.canvas, 0, 0, box.width, rows, box.x, box.y + y, box.width, rows);
    });
  }
  photo.close();
  return { canvas, ctx };
}

const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage = async ({ data: job }: MessageEvent<ExportJob>) => {
  try {
    const { canvas, ctx } = compose(job);
    const blob = await encodeImage(job.format, canvas, ctx);
    worker.postMessage({ blob } satisfies ExportReply);
  } catch {
    worker.postMessage({ failed: true } satisfies ExportReply);
  } finally {
    job.photo.close();
    job.layer.close();
  }
};
