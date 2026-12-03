import type { DraftMaskOp, Mask, MaskLayer, MaskMode, MaskOp, PenPoint, Point } from '../contracts.ts';
import type { PhotoSize } from '../map/editComposition.ts';

type Tool = MaskOp['tool'];
export interface MaskTools {
  tool: Tool;
  mode: MaskMode;
  sizePx: number;
  featherPx: Record<Tool, number>;
  show: boolean;
}
export interface MaskSelection { maskId: number | null; opId?: number | null; insertAfterId?: number | null }
interface DocumentState {
  mask: Mask;
  selectedMaskId: number | null;
  selectedOpId: number | null;
  /** The last object drawn with Smart can still receive correction points. */
  liveSmartId: number | null;
  insertAfterId: number | null;
}
export interface MaskState extends DocumentState {
  photo: PhotoSize;
  past: readonly DocumentState[];
  future: readonly DocumentState[];
  nextId: number;
  nextName: number;
  penDraft: readonly PenPoint[];
  editing: boolean;
  tools: MaskTools;
}
export type MaskAction =
  | { type: 'start' | 'finish' | 'close' | 'dropDraft' | 'undoPoint' | 'undo' | 'redo' | 'clear' | 'newMask' }
  | { type: 'tool'; value: Tool }
  | { type: 'mode'; value: MaskMode }
  | { type: 'size' | 'feather'; value: number }
  | { type: 'show'; value: boolean }
  | { type: 'penPoint' | 'penHandle'; point: Point }
  | { type: 'commit'; op: DraftMaskOp; replaceId?: number; liveSmart?: boolean }
  | { type: 'select'; maskId: number; opId?: number | null }
  | { type: 'renameMask'; maskId: number; name: string }
  | { type: 'duplicateMask'; maskId: number; invert?: boolean }
  | { type: 'invertMask' | 'hideMask' | 'deleteMask'; maskId: number }
  | { type: 'duplicateOp' | 'invertOp' | 'deleteOp' | 'intersectAfter'; maskId: number; opId: number }
  | { type: 'updateOp'; maskId: number; opId: number; mode?: MaskMode; featherPx?: number }
  | { type: 'beginMove'; opIndex: number; pointIndex: number }
  | { type: 'move'; opIndex: number; pointIndex: number; point: Point }
  | { type: 'reset'; photo: PhotoSize };

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const longEdge = (photo: PhotoSize) => Math.max(photo.widthPx, photo.heightPx);
export const brushMaxSize = (photo: PhotoSize) => Math.max(1, longEdge(photo) / 2);
export function maxFeather({ photo, tools }: MaskState): number {
  const maximum = longEdge(photo) / 10;
  return tools.tool === 'brush' ? Math.min(maximum, tools.sizePx) : maximum;
}
export function clampPoint([x, y]: Point, photo: PhotoSize): Point {
  return [clamp(x, 0, photo.widthPx), clamp(y, 0, photo.heightPx)];
}
function emptyLayer(id: number, name: string): MaskLayer {
  return { id, name, hidden: false, inverted: false, components: [] };
}
export function initialMasks(photo: PhotoSize): MaskState {
  return {
    photo, mask: [], selectedMaskId: null, selectedOpId: null, liveSmartId: null, insertAfterId: null, past: [], future: [],
    nextId: 1, nextName: 1, penDraft: [], editing: false,
    tools: { tool: 'pen', mode: 'add', sizePx: Math.max(1, Math.round(longEdge(photo) / 40)),
      featherPx: { pen: 0, lasso: 0, brush: 0, smart: 0 }, show: true },
  };
}
function snapshot({ mask, selectedMaskId, selectedOpId, liveSmartId, insertAfterId }: MaskState): DocumentState {
  return { mask, selectedMaskId, selectedOpId, liveSmartId, insertAfterId };
}
function remember(state: MaskState, mask: Mask, change: Partial<MaskState> = {}): MaskState {
  return { ...state, mask, past: [...state.past, snapshot(state)], future: [], ...change };
}
function replaceLayer(mask: Mask, layer: MaskLayer): Mask {
  return mask.map(item => item.id === layer.id ? layer : item);
}
function insertComponent(layer: MaskLayer, op: MaskOp, after?: number | null, replaceId?: number): MaskLayer {
  const components = layer.components.slice();
  if (replaceId != null) {
    const i = components.findIndex(item => item.id === replaceId);
    if (i < 0) return layer;
    components[i] = op;
  } else {
    const i = components.findIndex(item => item.id === after);
    components.splice(i < 0 ? components.length : i + 1, 0, after == null ? op : { ...op, mode: 'intersect' });
  }
  return { ...layer, components };
}
/** Preview an uncommitted component at the exact position it will occupy on confirmation. */
export function withDraft(mask: Mask, selection: MaskSelection, draft: DraftMaskOp, replaceId?: number): Mask {
  const layer = mask.find(item => item.id === selection.maskId);
  const original = layer?.components.find(item => item.id === replaceId);
  const op = { ...draft, id: replaceId ?? -1, inverted: draft.inverted ?? original?.inverted ?? false };
  if (!layer) return replaceId == null ? [...mask, { ...emptyLayer(-2, ''), components: [op] }] : mask;
  return replaceLayer(mask, insertComponent(layer, op, selection.insertAfterId, replaceId));
}
function commit(state: MaskState, draft: DraftMaskOp, replaceId?: number, liveSmart = false): MaskState {
  let geometry = draft;
  if (draft.tool === 'smart') {
    if (!draft.rings.some(ring => ring.length >= 6)) return state;
  } else if (draft.tool === 'pen') {
    if (draft.points.length < 3) return state;
  } else {
    if (draft.points.length < (draft.tool === 'lasso' ? 3 : 1)) return state;
    geometry = { ...draft, points: draft.points.map(p => clampPoint(p, state.photo)) };
  }
  const layer = state.mask.find(item => item.id === state.selectedMaskId);
  const original = layer?.components.find(item => item.id === replaceId);
  if (replaceId != null && !original) return state;
  let nextId = state.nextId;
  const target = layer ?? emptyLayer(nextId++, '遮罩 ' + state.nextName);
  const op = { ...geometry, id: original?.id ?? nextId++, inverted: draft.inverted ?? original?.inverted ?? false };
  const edited = insertComponent(target, op, state.insertAfterId, replaceId);
  const active = liveSmart && op.tool === 'smart' ? op.id : null;
  return remember(state, layer ? replaceLayer(state.mask, edited) : [...state.mask, edited], {
    nextId, nextName: state.nextName + (layer ? 0 : 1), selectedMaskId: edited.id, selectedOpId: active, liveSmartId: active,
    insertAfterId: null, penDraft: [],
    tools: state.insertAfterId == null ? state.tools : { ...state.tools, mode: 'add' },
  });
}
function closePen(state: MaskState): MaskState {
  return commit(state, { tool: 'pen', points: state.penDraft, mode: state.tools.mode, featherPx: state.tools.featherPx.pen });
}
function select(state: MaskState, maskId: number, opId?: number | null): MaskState {
  const layer = state.mask.find(item => item.id === maskId);
  const op = layer?.components.find(item => item.id === opId);
  if (!layer || (opId != null && !op)) return state;
  const tools = op ? { ...state.tools, tool: op.tool, mode: op.mode,
    featherPx: { ...state.tools.featherPx, [op.tool]: op.featherPx } } : state.tools;
  return { ...state, tools, selectedMaskId: maskId, selectedOpId: op?.id ?? null, liveSmartId: null, insertAfterId: null, penDraft: [] };
}
export function editMasks(state: MaskState, action: MaskAction): MaskState {
  const { tools, penDraft, mask, past, future } = state;
  switch (action.type) {
    case 'reset': return initialMasks(action.photo);
    case 'start': return { ...state, editing: true };
    case 'finish': {
      const closed = closePen(state);
      return { ...closed, penDraft: [], editing: false, insertAfterId: null, liveSmartId: null,
        selectedOpId: closed.liveSmartId == null ? closed.selectedOpId : null };
    }
    case 'tool': {
      const closed = closePen(state);
      return { ...closed, penDraft: [], selectedOpId: null, liveSmartId: null, tools: { ...closed.tools, tool: action.value } };
    }
    case 'mode': return { ...state, insertAfterId: action.value === 'intersect' ? state.insertAfterId : null,
      tools: { ...tools, mode: action.value } };
    case 'show': return { ...state, tools: { ...tools, show: action.value } };
    case 'size': {
      const sizePx = clamp(action.value, 1, brushMaxSize(state.photo));
      const featherPx = { ...tools.featherPx, brush: Math.min(tools.featherPx.brush, sizePx) };
      return { ...state, tools: { ...tools, sizePx, featherPx } };
    }
    case 'feather': {
      const featherPx = { ...tools.featherPx, [tools.tool]: clamp(action.value, 0, maxFeather(state)) };
      return { ...state, tools: { ...tools, featherPx } };
    }
    case 'penPoint': return { ...state, penDraft: [...penDraft, { at: clampPoint(action.point, state.photo) }] };
    case 'penHandle': {
      const last = penDraft.at(-1);
      if (!last) return state;
      const [x, y] = last.at;
      const point: PenPoint = { ...last, out: action.point, in: [2 * x - action.point[0], 2 * y - action.point[1]] };
      return { ...state, penDraft: [...penDraft.slice(0, -1), point] };
    }
    case 'close': return closePen(state);
    case 'undoPoint': return { ...state, penDraft: penDraft.slice(0, -1) };
    case 'dropDraft': return { ...state, penDraft: [] };
    case 'commit': return commit(state, action.op, action.replaceId, action.liveSmart);
    case 'select': return select(closePen(state), action.maskId, action.opId);
    case 'newMask': {
      const closed = closePen(state);
      const layer = emptyLayer(closed.nextId, '遮罩 ' + closed.nextName);
      return remember(closed, [...closed.mask, layer], { selectedMaskId: layer.id, selectedOpId: null, liveSmartId: null, insertAfterId: null,
        nextId: closed.nextId + 1, nextName: closed.nextName + 1, penDraft: [], tools: { ...closed.tools, mode: 'add' } });
    }
    case 'renameMask': case 'invertMask': case 'hideMask': case 'duplicateMask': case 'deleteMask': {
      const layer = mask.find(item => item.id === action.maskId);
      if (!layer) return state;
      if (action.type === 'duplicateMask') {
        let nextId = state.nextId;
        const copy = { ...layer, id: nextId++, name: layer.name + ' 副本', inverted: action.invert ? !layer.inverted : layer.inverted,
          components: layer.components.map(op => ({ ...op, id: nextId++ })) };
        const result = mask.slice();
        result.splice(mask.indexOf(layer) + 1, 0, copy);
        return remember(state, result, { nextId, selectedMaskId: copy.id, selectedOpId: null, liveSmartId: null, insertAfterId: null, penDraft: [] });
      }
      if (action.type === 'deleteMask') {
        const result = mask.filter(item => item !== layer);
        const next = result[Math.min(mask.indexOf(layer), result.length - 1)];
        return remember(state, result, layer.id === state.selectedMaskId
          ? { selectedMaskId: next?.id ?? null, selectedOpId: null, liveSmartId: null, insertAfterId: null, penDraft: [] } : {});
      }
      if (action.type === 'renameMask') {
        const name = action.name.trim();
        return name && name !== layer.name ? remember(state, replaceLayer(mask, { ...layer, name })) : state;
      }
      const edited = action.type === 'invertMask' ? { ...layer, inverted: !layer.inverted } : { ...layer, hidden: !layer.hidden };
      return remember(state, replaceLayer(mask, edited));
    }
    case 'duplicateOp': case 'deleteOp': case 'invertOp': case 'updateOp': case 'intersectAfter': {
      const layer = mask.find(item => item.id === action.maskId);
      const op = layer?.components.find(item => item.id === action.opId);
      if (!layer || !op) return state;
      if (action.type === 'intersectAfter') return { ...state, selectedMaskId: layer.id, selectedOpId: null, liveSmartId: null,
        insertAfterId: op.id, tools: { ...tools, mode: 'intersect' }, penDraft: [] };
      const components = layer.components.slice(), index = components.indexOf(op);
      if (action.type === 'duplicateOp') {
        const copy = { ...op, id: state.nextId };
        components.splice(index + 1, 0, copy);
        const edited = remember(state, replaceLayer(mask, { ...layer, components }), { nextId: state.nextId + 1 });
        return select(edited, layer.id, copy.id);
      }
      if (action.type === 'deleteOp') {
        components.splice(index, 1);
        return remember(state, replaceLayer(mask, { ...layer, components }), {
          selectedOpId: state.selectedOpId === op.id ? null : state.selectedOpId,
          liveSmartId: state.liveSmartId === op.id ? null : state.liveSmartId,
          insertAfterId: state.insertAfterId === op.id ? null : state.insertAfterId,
        });
      }
      if (action.type === 'invertOp') components[index] = { ...op, inverted: !op.inverted };
      else if (action.type === 'updateOp') {
        const limit = Math.min(longEdge(state.photo) / 10, op.tool === 'brush' ? op.sizePx : Infinity);
        const featherPx = clamp(action.featherPx ?? op.featherPx, 0, limit), mode = action.mode ?? op.mode;
        if (mode === op.mode && featherPx === op.featherPx) return state;
        components[index] = { ...op, mode, featherPx };
      }
      const edited = remember(state, replaceLayer(mask, { ...layer, components }));
      return state.selectedOpId === op.id && state.liveSmartId !== op.id ? select(edited, layer.id, op.id) : edited;
    }
    case 'beginMove': return remember(state, mask);
    case 'move': {
      const layer = mask.find(item => item.id === state.selectedMaskId);
      const op = layer?.components[action.opIndex];
      if (!layer || op?.tool !== 'pen') return state;
      const point = op.points[action.pointIndex];
      if (!point) return state;
      const at = clampPoint(action.point, state.photo);
      const dx = at[0] - point.at[0], dy = at[1] - point.at[1];
      if (!dx && !dy) return state;
      const next: PenPoint = { at };
      if (point.in) next.in = [point.in[0] + dx, point.in[1] + dy];
      if (point.out) next.out = [point.out[0] + dx, point.out[1] + dy];
      const points = op.points.slice();
      points[action.pointIndex] = next;
      const components = layer.components.slice();
      components[action.opIndex] = { ...op, points };
      return { ...state, mask: replaceLayer(mask, { ...layer, components }) };
    }
    case 'undo': case 'redo': {
      const undo = action.type === 'undo';
      const target = (undo ? past : future).at(-1);
      if (!target) return state;
      const restored = { ...state, ...target, penDraft: [], past: undo ? past.slice(0, -1) : [...past, snapshot(state)],
        future: undo ? [...future, snapshot(state)] : future.slice(0, -1) };
      // Keep the next object's combination mode and feather independent from the restored one.
      if (restored.liveSmartId != null) return { ...restored, tools: { ...tools, tool: 'smart' } };
      return target.selectedOpId != null && target.selectedMaskId != null
        ? select(restored, target.selectedMaskId, target.selectedOpId) : restored;
    }
    case 'clear': return remember(state, [], { selectedMaskId: null, selectedOpId: null, liveSmartId: null, insertAfterId: null, penDraft: [] });
  }
}
