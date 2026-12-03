import type { Region } from './types.ts';

// Clockwise cell edges: top, right, bottom, left. At a diagonal saddle keep
// the two foreground pixels separate (4-connectivity). Pad with background.
const cellEdges = [[], [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2],
  [2, 3], [2, 0], [0, 1, 2, 3], [2, 1], [1, 3], [1, 0], [0, 3], []];
type Vertex = [number, number];

function simplifyArc(points: Vertex[], tolerance: number): Vertex[] {
  const keep = new Uint8Array(points.length);
  const last = points.length - 1;
  keep[0] = keep[last] = 1;
  const ranges = [[0, last]];
  while (ranges.length) {
    const [start, end] = ranges.pop()!;
    const [x, y] = points[start];
    const dx = points[end][0] - x, dy = points[end][1] - y;
    const lengthSquared = dx * dx + dy * dy;
    let max = tolerance * tolerance, next = -1;
    for (let i = start + 1; i < end; i++) {
      const px = points[i][0] - x, py = points[i][1] - y;
      const t = lengthSquared ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared)) : 0;
      const distance = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (distance > max) { max = distance; next = i; }
    }
    if (next >= 0) {
      keep[next] = 1;
      ranges.push([start, next], [next, end]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyRing(points: Vertex[], tolerance: number) {
  // Split the closed curve at a distant vertex so both open arcs have valid endpoints.
  let opposite = 1, longest = 0;
  for (let i = 1; i < points.length; i++) {
    const distance = (points[i][0] - points[0][0]) ** 2 + (points[i][1] - points[0][1]) ** 2;
    if (distance > longest) { longest = distance; opposite = i; }
  }
  const first = simplifyArc(points.slice(0, opposite + 1), tolerance);
  const second = simplifyArc([...points.slice(opposite), points[0]], tolerance);
  const result = [...first.slice(0, -1), ...second.slice(0, -1)];
  return Float32Array.from((result.length >= 3 ? result : points).flat());
}

export function trace(mask: Uint8Array, w: number, h: number, rect: Region, tolerance = 1) {
  // A half-grid integer indexes the shared intersection of two adjacent cells.
  const stride = 2 * w + 3, neighbors = new Map<number, number[]>();
  const on = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && mask[y*w+x] >= 128 ? 1 : 0;
  function link(a: number, b: number) {
    const ends = neighbors.get(a);
    if (ends) ends.push(b); else neighbors.set(a, [b]);
  }
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const index = on(x,y) | (on(x+1,y) << 1) | (on(x+1,y+1) << 2) | (on(x,y+1) << 3);
    const pairs = cellEdges[index];
    if (!pairs.length) continue;
    const middle = (2*y + 2) * stride + 2*x + 2;
    const sides = [middle-stride, middle+1, middle+stride, middle-1];
    for (let i = 0; i < pairs.length; i += 2) {
      const a = sides[pairs[i]], b = sides[pairs[i+1]];
      link(a, b);
      link(b, a);
    }
  }
  const rings: Float32Array[] = [];
  for (const start of neighbors.keys()) {
    const points: Vertex[] = [];
    let current = start, previous = -1;
    do {
      const [a,b] = neighbors.get(current)!;
      neighbors.delete(current);
      points.push([rect.x + (current % stride) * rect.width / (2*w),
        rect.y + Math.floor(current/stride) * rect.height / (2*h)]);
      const next = a === previous ? b : a;
      previous = current;
      current = next;
    } while (current !== start);
    rings.push(simplifyRing(points, tolerance));
  }
  return rings;
}
