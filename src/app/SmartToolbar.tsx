import { useSyncExternalStore } from 'react';
import type { SmartGesture } from './smartObjects.ts';
import type { SmartSession } from '../smart/session.ts';
import type { MaskAction, MaskState } from './maskEditor.ts';
import type { MaskZoomStatus } from './maskZoomStatus.ts';
import { MaskToolbar } from './MaskToolbar.tsx';
import { strings } from './strings.ts';

const t = strings.smart;

interface Props {
  state: MaskState; edit: (action: MaskAction) => void; zoomStatus: MaskZoomStatus;
  session: SmartSession; finish: () => void; gesture: (input: SmartGesture) => void;
  clearPoints: () => void; retryInference: () => void;
}
export function SmartToolbar({ session, finish, gesture, clearPoints, retryInference, ...toolbar }: Props) {
  const s = useSyncExternalStore(session.subscribe, session.snapshot);
  const working = s.stage === 'coarse' || s.stage === 'refining' || s.stage === 'polishing';
  const status = { idle: '', detecting: t.detecting, consent: '', loading: t.loading,
    coarse: t.coarse, refining: t.refining, polishing: t.polishing, error: '',
    ready: s.hasMask ? t.selected : t.ready }[s.stage];
  return <MaskToolbar {...toolbar} canUndo={s.canUndo} canRedo={s.canRedo}>
    <div className="smart-controls" aria-busy={working}>
      {s.cpuNotice && <div className="smart-cpu-note" role="status">{t.cpuNotice}
        <button type="button" className="secondary" aria-label={t.closeCpuNotice} onClick={() => session.dismissCpuNotice()}>{t.close}</button></div>}
      {s.stage === 'consent' ? <><span>{t.consent(s.downloadMB)}</span>
        <button type="button" onClick={() => session.confirmDownload()}>{t.confirmDownload}</button></> : <>
        <span role="status">{s.message || status}</span>
        {s.stage === 'loading' && <><progress aria-label={t.progress} value={s.progress} max={1} /><span>{Math.round(s.progress * 100)}%</span></>}
        {s.stage === 'error' && <button type="button" onClick={retryInference}>{t.retry}</button>}
        {s.candidates.length > 0 && <label>{t.candidate} <select value={s.selected}
          onChange={e => gesture({ kind: 'candidate', candidate: Number(e.currentTarget.value) })}>
          {s.candidates.map((index, i) => <option key={index} value={index}>{t.candidateOption(i + 1)}</option>)}</select></label>}
        {(s.count > 0 || s.dirty) && <button type="button" className="secondary"
          onClick={clearPoints}>{t.clearPoints}</button>}
        {s.hasMask && (s.dirty || toolbar.state.liveSmartId != null) && <button type="button" onClick={finish}>{t.confirm}</button>}
      </>}
    </div>
  </MaskToolbar>;
}
