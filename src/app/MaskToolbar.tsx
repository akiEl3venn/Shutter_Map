import { useSyncExternalStore, type ReactNode } from 'react';
import type { MaskZoomStatus } from './maskZoomStatus.ts';
import { NumberField, Radios, Range } from './EditPanel.tsx';
import { brushMaxSize, maxFeather, type MaskAction, type MaskState } from './maskEditor.ts';
import { strings as s } from './strings.ts';

function ZoomControls({ status }: { status: MaskZoomStatus }) {
  const { percent, fitted, failed } = useSyncExternalStore(status.subscribe, status.snapshot);
  return <>
    <span className="mask-zoom">{s.maskZoomLabel} {percent}% <button type="button" className="secondary"
      disabled={fitted} onClick={() => status.fit()}>{s.maskZoomFit}</button></span>
    {failed && <span>{s.maskFullFailed}</span>}
  </>;
}

export function MaskToolbar({ state, edit, zoomStatus, children, canUndo, canRedo }: {
  state: MaskState; edit: (action: MaskAction) => void; zoomStatus: MaskZoomStatus; children?: ReactNode;
  canUndo?: boolean; canRedo?: boolean;
}) {
  const { tools, penDraft } = state;
  const group = state.mask.find(layer => layer.id === state.selectedMaskId);
  const op = group?.components.find(component => component.id === state.selectedOpId);
  const editingComponent = op?.tool === 'pen' || (op?.tool === 'smart' && op.id !== state.liveSmartId);
  const selected = state.insertAfterId == null && editingComponent ? op : undefined;
  const sizeLimit = brushMaxSize(state.photo);
  const feather = selected?.featherPx ?? tools.featherPx[tools.tool];
  const featherLimit = maxFeather(state);
  const size = (value: number) => edit({ type: 'size', value });
  const fade = (value: number) => edit(group && selected
    ? { type: 'updateOp', maskId: group.id, opId: selected.id, featherPx: value } : { type: 'feather', value });
  return <div className="mask-toolbar" role="group" aria-label={s.maskTitle}>
    <Radios title={s.maskTool} value={tools.tool}
      options={[[ 'pen', s.maskPen ], [ 'lasso', s.maskLasso ], [ 'brush', s.maskBrush ], [ 'smart', s.maskSmart ]]}
      change={value => edit({ type: 'tool', value })} />
    <Radios title={s.maskMode} value={state.insertAfterId != null ? 'intersect' : selected?.mode ?? tools.mode}
      options={[[ 'add', s.maskAdd ], [ 'subtract', s.maskSubtract ], [ 'intersect', s.maskIntersect ]]}
      change={value => edit(group && selected ? { type: 'updateOp', maskId: group.id, opId: selected.id, mode: value }
        : { type: 'mode', value })} />
    {/* Always there, so that switching tools never changes the toolbar's height and with it the photo's size. */}
    <fieldset className="mask-slider" disabled={tools.tool !== 'brush'}>
      <NumberField label={s.maskSize} value={tools.sizePx} min={1} max={sizeLimit} log unit="px" change={size} />
      <Range compact label={s.maskSize} min={0} max={1} step={0.001}
        value={sizeLimit > 1 ? Math.log(tools.sizePx) / Math.log(sizeLimit) : 0}
        display={tools.sizePx + ' px'} change={t => size(Math.round(sizeLimit ** t))} />
    </fieldset>
    <div className="mask-slider">
      <NumberField label={s.maskFeather} value={feather} min={0} max={featherLimit}
        unit={feather ? 'px' : s.featherHard} change={fade} />
      <Range compact label={s.maskFeather} min={0} max={featherLimit} value={feather}
        display={feather ? feather + ' px' : s.featherHard} change={fade} />
    </div>
    <label className="edit-check"><input type="checkbox" checked={tools.show}
      onChange={e => edit({ type: 'show', value: e.currentTarget.checked })} />{s.maskShow}</label>
    <div className="mask-actions">
      <button type="button" className="secondary" disabled={!(canUndo || penDraft.length || state.past.length)}
        onClick={() => edit({ type: penDraft.length ? 'undoPoint' : 'undo' })}>{s.maskUndo}</button>
      <button type="button" className="secondary" disabled={!(canRedo || state.future.length)}
        onClick={() => edit({ type: 'redo' })}>{s.maskRedo}</button>
      <button type="button" onClick={() => edit({ type: 'finish' })}>{s.maskDone}</button>
    </div>
    {children}
    <div className="mask-hint muted"><span>{s.maskHints[tools.tool]} {s.maskZoomHint}</span>
      <ZoomControls status={zoomStatus} /></div>
  </div>;
}
