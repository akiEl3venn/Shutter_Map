import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { applySmartGesture, saveSmartResult, selectedSmart, type SmartGesture } from './smartObjects.ts';
import type { PhotoSession } from '../contracts.ts';
import type { SmartSession } from '../smart/session.ts';
import type { MaskAction, MaskState } from './maskEditor.ts';

export function useSmartMasks(photo: PhotoSession | null, masks: MaskState, dispatch: (a: MaskAction) => void) {
  const [session, setSession] = useState<SmartSession>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const tail = useRef<Promise<void> | null>(null);
  const latest = useRef(masks);
  useLayoutEffect(() => { latest.current = masks; }, [masks]);
  const generation = useRef(0);
  const active = !!photo && masks.editing && masks.tools.tool === 'smart';
  const selected = selectedSmart(masks);
  useEffect(() => {
    if (!active || session) return;
    let live = true;
    setFailed(false);
    void import('../smart/session.ts').then(({ SmartSession }) => {
      if (live) setSession(new SmartSession());
    }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [active, session, attempt]);
  useLayoutEffect(() => {
    generation.current++;
    tail.current = null;
    if (!active || !session) return;
    session.start();
    return () => { generation.current++; session.stop(); };
  }, [photo, active, session]);
  useLayoutEffect(() => {
    if (!active || !session) return;
    if (selected) session.edit(selected);
    else session.clear();
    // Styling changes preserve live point history. Restoring different geometry reloads it.
  }, [active, session, selected?.id, selected?.rings, masks.liveSmartId]);

  // Serialise model gestures and document commands together. A quick second click
  // may arrive before the first encoder completes, or before React assigns its component ID.
  function enqueue(job: (isCurrent: () => boolean) => void | Promise<void>) {
    const version = generation.current;
    const isCurrent = () => version === generation.current;
    const task = (tail.current ?? Promise.resolve()).then(() => {
      if (isCurrent()) return job(isCurrent);
    }).catch(() => { /* Retryable inference errors are displayed by the session. */ });
    tail.current = task;
    void task.then(() => { if (tail.current === task) tail.current = null; });
  }
  const write = (action: MaskAction) => flushSync(() => dispatch(action));
  function gesture(input: SmartGesture) {
    if (active && session) enqueue(current => applySmartGesture(session, input, () => latest.current, write, current));
  }
  function edit(action: MaskAction) {
    if (!active || !session) { dispatch(action); return; }
    enqueue(async current => {
      const s = session.snapshot(), state = latest.current;
      if (action.type === 'undo' && s.canUndo) { session.undo(); await session.settled(); return; }
      if (action.type === 'redo' && s.canRedo) { session.redo(); await session.settled(); return; }
      if (action.type === 'select' && action.maskId === state.selectedMaskId && action.opId != null
          && action.opId === state.selectedOpId && action.opId !== state.liveSmartId) return;
      const stays = ['mode', 'size', 'feather', 'show', 'updateOp'].includes(action.type);
      if (!stays && s.dirty && action.type !== 'undo' && action.type !== 'redo') {
        await saveSmartResult(session, state, write, current);
        if (!current()) return;
      }
      write(action);
    });
  }
  function finish() {
    if (!session) return;
    enqueue(async current => {
      const state = latest.current;
      if (session.snapshot().dirty) await saveSmartResult(session, state, write, current);
      else if (state.selectedMaskId != null) write({ type: 'select', maskId: state.selectedMaskId });
    });
  }
  function clearPoints() {
    if (!session) return;
    enqueue(() => {
      const state = latest.current;
      if (state.liveSmartId != null && session.targetId === state.liveSmartId && state.selectedMaskId != null)
        write({ type: 'deleteOp', maskId: state.selectedMaskId, opId: state.liveSmartId });
      else session.clearDraft();
    });
  }
  function retryInference() {
    if (!session) return;
    enqueue(async current => {
      session.retry();
      await session.settled();
      const state = latest.current;
      if (current() && session.snapshot().dirty && session.snapshot().hasMask
          && (session.targetId == null || session.targetId === state.liveSmartId))
        await saveSmartResult(session, state, write, current);
    });
  }
  return { session, edit, gesture, finish, clearPoints, retryInference, failed, retry: () => setAttempt(n => n + 1) };
}
