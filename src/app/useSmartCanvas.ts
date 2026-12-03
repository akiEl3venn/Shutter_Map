import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react';
import type { Mask, PhotoSession, Point } from '../contracts.ts';
import { withDraft, type MaskState } from './maskEditor.ts';
import { selectedSmart, type SmartGesture } from './smartObjects.ts';
import { smartRegion } from './smartRegion.ts';
import type { MaskDetail } from './maskDetail.ts';
import { toPhoto, type Frame, type MaskView } from './maskView.ts';
import type { Region, SmartGeometry, SmartSession } from '../smart/session.ts';


type Event = PointerEvent<HTMLCanvasElement>;

export function useSmartCanvas(session: SmartSession | undefined, state: MaskState, photo: PhotoSession | null,
  redraw: RefObject<() => void>, canvas: RefObject<HTMLCanvasElement | null>, view: RefObject<MaskView>,
  detail: RefObject<MaskDetail | undefined>, gesture: (input: SmartGesture) => void) {
  const active = state.editing && state.tools.tool === 'smart';
  const press = useRef<{ id: number; x: number; y: number; origin: Point; box?: Region } | null>(null);
  useLayoutEffect(() => {
    if (!active || !photo || !session) return;
    const off = session.subscribe(() => redraw.current());
    return () => { press.current = null; off(); };
  }, [active, photo, session, redraw]);
  function observe(frame: Frame) {
    const source = detail.current;
    if (!active || !source || !session) return;
    session.observe(smartRegion(view.current, frame), (region, w, h) => source.modelCrop(region, w, h));
  }
  function locate(e: Event) {
    const box = canvas.current!.getBoundingClientRect();
    const frame = { photo: state.photo, widthCss: box.width, heightCss: box.height };
    return { frame, point: toPhoto(view.current, frame, e.clientX - box.left, e.clientY - box.top) };
  }
  function dragRegion(a: Point, b: Point, f: Frame) {
    const top = toPhoto(view.current, f, 0, 0);
    const bottom = toPhoto(view.current, f, f.widthCss, f.heightCss);
    const x = Math.max(0, Math.floor(top[0]), Math.floor(Math.min(a[0], b[0])));
    const y = Math.max(0, Math.floor(top[1]), Math.floor(Math.min(a[1], b[1])));
    const right = Math.min(f.photo.widthPx, Math.ceil(bottom[0]), Math.ceil(Math.max(a[0], b[0])));
    const end = Math.min(f.photo.heightPx, Math.ceil(bottom[1]), Math.ceil(Math.max(a[1], b[1])));
    if (right - x < 2 || end - y < 2) return;
    return { x, y, width: right - x, height: end - y };
  }
  function down(e: Event) {
    if (!active) return false;
    if (session && e.button === 0 && !press.current) {
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, origin: locate(e).point };
    }
    return true;
  }
  function move(e: Event) {
    if (!active) return false;
    const start = press.current;
    if (start?.id === e.pointerId && Math.hypot(e.clientX-start.x, e.clientY-start.y) > 5) {
      const { frame, point } = locate(e);
      start.box = dragRegion(start.origin, point, frame);
      redraw.current();
    }
    return true;
  }
  function up(e: Event) {
    if (!active) return false;
    const start = press.current;
    if (!start || start.id !== e.pointerId) return true;
    press.current = null;
    const { frame, point } = locate(e);
    observe(frame);
    if (Math.hypot(e.clientX-start.x, e.clientY-start.y) > 5) {
      const rect = dragRegion(start.origin, point, frame);
      if (rect) gesture({ kind: 'box', box: rect, view: smartRegion(view.current, frame) });
      redraw.current();
    } else if (point[0] >= 0 && point[1] >= 0 && point[0] < frame.photo.widthPx && point[1] < frame.photo.heightPx) {
      gesture({ kind: e.altKey ? 'negative' : e.shiftKey ? 'positive' : 'point', point, view: smartRegion(view.current, frame) });
    }
    return true;
  }
  const cache = useRef<{ state: MaskState; geometry: SmartGeometry; mask: Mask } | null>(null);
  function mask() {
    const geometry = active && session?.current();
    if (!geometry || !session?.snapshot().dirty) { cache.current = null; return state.mask; }
    if (cache.current?.state === state && cache.current.geometry === geometry) return cache.current.mask;
    const original = session.targetId == null ? undefined : selectedSmart(state);
    const result = withDraft(state.mask, { maskId: state.selectedMaskId, insertAfterId: state.insertAfterId },
      { ...geometry, mode: original?.mode ?? state.tools.mode, featherPx: original?.featherPx ?? state.tools.featherPx.smart },
      original?.id);
    cache.current = { state, geometry, mask: result };
    return result;
  }
  return { active, observe, down, move, up, mask,
    cancel: () => { const pending = press.current; press.current = null; if (pending?.box) redraw.current(); },
    draw: (ctx: CanvasRenderingContext2D, px: number) => {
      if (!active || !session) return;
      const status = session.snapshot();
      ctx.save();
      ctx.lineWidth = 1.5 * px; ctx.strokeStyle = '#fff';
      for (const p of status.prompts) {
        ctx.fillStyle = p.positive ? '#23774b' : '#bd493e';
        ctx.beginPath(); ctx.arc(p.x, p.y, 5 * px, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(p.x - 2.5 * px, p.y); ctx.lineTo(p.x + 2.5 * px, p.y);
        if (p.positive) { ctx.moveTo(p.x, p.y - 2.5 * px); ctx.lineTo(p.x, p.y + 2.5 * px); }
        ctx.stroke();
      }
      ctx.restore();
      const box = press.current?.box ?? status.box;
      if (!box) return;
      ctx.save();
      ctx.lineWidth = 2 * px; ctx.strokeStyle = 'white'; ctx.setLineDash([5 * px, 3 * px]);
      ctx.strokeRect(box.x, box.y, box.width, box.height); ctx.restore();
    } };
}
