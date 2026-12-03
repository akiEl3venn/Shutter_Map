import type { Mask, MaskOp, PenPoint, Point } from '../contracts.ts';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface Box { x: number; y: number; width: number; height: number }

export function polyline(points: readonly Point[]): Path2D {
  const path = new Path2D();
  if (points.length) {
    path.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) path.lineTo(...points[i]);
  }
  return path;
}

export function penPath(points: readonly PenPoint[], closed: boolean): Path2D {
  const path = new Path2D();
  if (!points.length) return path;
  path.moveTo(...points[0].at);
  const edges = closed ? points.length : points.length - 1;
  for (let i = 0; i < edges; i++) {
    const from = points[i], to = points[(i + 1) % points.length];
    if (from.out || to.in) path.bezierCurveTo(...(from.out ?? from.at), ...(to.in ?? to.at), ...to.at);
    else path.lineTo(...to.at);
  }
  if (closed) path.closePath();
  return path;
}

function extent(op: MaskOp) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  function include([x, y]: Point) {
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  if (op.tool === 'smart') {
    for (const ring of op.rings) {
      for (let i = 0; i + 1 < ring.length; i += 2) include([ring[i], ring[i + 1]]);
    }
  } else if (op.tool === 'pen') {
    for (const p of op.points) {
      include(p.at);
      if (p.in) include(p.in);
      if (p.out) include(p.out);
    }
  } else {
    for (const p of op.points) include(p);
  }
  // A Bézier stays inside its control points. Allow for round caps and the tails of the blur.
  const reach = op.featherPx + (op.tool === 'brush' ? op.sizePx / 2 : 0);
  return { left: left - reach, right: right + reach, top: top - reach, bottom: bottom + reach };
}

/** Smallest whole-pixel cutout covering the additive operations and their soft edges. */
export function maskBounds(mask: Mask, widthPx: number, heightPx: number): Box | null {
  let left = widthPx, top = heightPx, right = 0, bottom = 0;
  for (const layer of mask) {
    if (layer.hidden) continue;
    if (layer.inverted) return { x: 0, y: 0, width: widthPx, height: heightPx };
    for (const op of layer.components) {
      if (op.mode !== 'add') continue;
      if (op.inverted) return { x: 0, y: 0, width: widthPx, height: heightPx };
      const box = extent(op);
      left = Math.min(left, box.left); right = Math.max(right, box.right);
      top = Math.min(top, box.top); bottom = Math.max(bottom, box.bottom);
    }
  }
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
  const width = Math.min(widthPx, Math.ceil(right)) - x;
  const height = Math.min(heightPx, Math.ceil(bottom)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function shape(op: MaskOp): Path2D {
  if (op.tool === 'pen') return penPath(op.points, true);
  if (op.tool === 'smart') {
    const path = new Path2D();
    for (const ring of op.rings) {
      if (ring.length < 6) continue;
      path.moveTo(ring[0], ring[1]);
      for (let i = 2; i + 1 < ring.length; i += 2) path.lineTo(ring[i], ring[i + 1]);
      path.closePath();
    }
    return path;
  }
  if (op.tool === 'brush' && op.points.length === 1) {
    const dab = new Path2D();
    dab.arc(...op.points[0], op.sizePx / 2, 0, 2 * Math.PI);
    return dab;
  }
  return polyline(op.points);
}
function drawShape(ctx: Context, op: MaskOp, path: Path2D, right: number, scale: number, ox: number, oy: number) {
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = '#fff';
  ctx.lineCap = ctx.lineJoin = 'round';
  // Displace the opaque shape outside the viewport, retaining only its centered soft shadow.
  const blur = op.featherPx * scale / 2;
  const shift = blur ? Math.max(0, Math.ceil((right - ox) * scale) + 1) : 0;
  ctx.setTransform(scale, 0, 0, scale, -ox * scale - shift, -oy * scale);
  if (blur) {
    ctx.shadowColor = '#fff';
    ctx.shadowBlur = blur;
    ctx.shadowOffsetX = shift;
  }
  if (op.tool === 'brush' && op.points.length > 1) {
    ctx.lineWidth = op.sizePx;
    ctx.stroke(path);
  } else ctx.fill(path, op.tool === 'smart' ? 'evenodd' : 'nonzero');
  ctx.restore();
}

function surface(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('canvas-unavailable');
  return ctx;
}
function complement(ctx: OffscreenCanvasRenderingContext2D) {
  ctx.globalCompositeOperation = 'source-out';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.globalCompositeOperation = 'source-over';
}
/** Scratch buffers are reused across all mask layers and strips. The callback may consume or modify each strip. */
export function visitMaskStrips(mask: Mask, scale: number, [ox, oy]: Point, width: number, height: number,
  visit: (alpha: OffscreenCanvasRenderingContext2D, y: number, rows: number) => void) {
  const layers = mask.filter(layer => !layer.hidden && (layer.components.length || layer.inverted)).map(layer => ({
    inverted: layer.inverted, components: layer.components.map(op => ({ op, box: extent(op), path: shape(op) })),
  }));
  if (!layers.length || width <= 0 || height <= 0) return;
  const stripHeight = Math.min(height, Math.max(1, Math.floor(1_500_000 / width)));
  const alpha = surface(width, stripHeight), group = surface(width, stripHeight);
  let isolated: OffscreenCanvasRenderingContext2D | undefined;
  try {
    for (let y = 0; y < height; y += stripHeight) {
      const top = oy + y / scale, bottom = top + stripHeight / scale;
      alpha.globalCompositeOperation = 'source-over';
      alpha.clearRect(0, 0, width, stripHeight);
      for (const layer of layers) {
        group.clearRect(0, 0, width, stripHeight);
        for (const { op, box, path } of layer.components) {
          const present = box.bottom >= top && box.top <= bottom && box.right >= ox && box.left <= ox + width / scale;
          const combine = op.mode === 'intersect' ? 'destination-in' : op.mode === 'subtract' ? 'destination-out' : 'source-over';
          if (!op.inverted && op.mode !== 'intersect') {
            if (present) {
              group.globalCompositeOperation = combine;
              drawShape(group, op, path, box.right, scale, ox, top);
            }
          } else {
            isolated ??= surface(width, stripHeight);
            isolated.clearRect(0, 0, width, stripHeight);
            if (present) drawShape(isolated, op, path, box.right, scale, ox, top);
            if (op.inverted) complement(isolated);
            // Drawing the full rectangle multiplies destination alpha even OUTSIDE the shape.
            group.globalCompositeOperation = combine;
            group.drawImage(isolated.canvas, 0, 0);
          }
        }
        if (layer.inverted) complement(group);
        alpha.drawImage(group.canvas, 0, 0);
      }
      visit(alpha, y, Math.min(stripHeight, height - y));
    }
  } finally {
    for (const ctx of [alpha, group, isolated]) if (ctx) ctx.canvas.width = ctx.canvas.height = 0;
  }
}
/** Replay in order on a cleared canvas positioned at origin in oriented photo pixels. */
export function drawMask(ctx: Context, mask: Mask, scale: number, origin: Point): void {
  const { width, height } = ctx.canvas;
  visitMaskStrips(mask, scale, origin, width, height, (alpha, y, rows) => {
    ctx.drawImage(alpha.canvas, 0, 0, width, rows, 0, y, width, rows);
  });
}
