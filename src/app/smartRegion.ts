import type { MaskRect } from '../contracts.ts';
import { toPhoto, type Frame, type MaskView } from './maskView.ts';

/** Keep a full model input's worth of source context even at 400% magnification. */
export function smartRegion(view: MaskView, frame: Frame): MaskRect {
  const a = toPhoto(view, frame, 0, 0);
  const b = toPhoto(view, frame, frame.widthCss, frame.heightCss);
  function axis(left: number, right: number, limit: number) {
    const start = Math.max(0, Math.floor(left)), end = Math.min(limit, Math.ceil(right));
    const size = Math.min(limit, Math.max(1024, end - start));
    return { origin: Math.max(0, Math.min(limit - size, Math.floor((start + end - size) / 2))), size };
  }
  const x = axis(a[0], b[0], frame.photo.widthPx), y = axis(a[1], b[1], frame.photo.heightPx);
  return { x: x.origin, y: y.origin, width: x.size, height: y.size };
}
