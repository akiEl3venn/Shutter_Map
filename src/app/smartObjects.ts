import type { MaskRect, Point } from '../contracts.ts';
import type { SmartSession } from '../smart/session.ts';
import type { MaskAction, MaskState } from './maskEditor.ts';

export type SmartGesture =
  | { kind: 'point' | 'positive' | 'negative'; point: Point; view: MaskRect }
  | { kind: 'box'; box: MaskRect; view: MaskRect }
  | { kind: 'candidate'; candidate: number };

type GestureSession = Pick<SmartSession, 'targetId' | 'clear' | 'pick' | 'box' | 'selectCandidate' | 'settled' | 'finish'> & {
  snapshot(): Pick<ReturnType<SmartSession['snapshot']>, 'stage' | 'dirty' | 'count' | 'hasMask'>;
};
type Dispatch = (action: MaskAction) => void;

export function selectedSmart(state: MaskState) {
  const layer = state.mask.find(item => item.id === state.selectedMaskId);
  const op = layer?.components.find(item => item.id === state.selectedOpId);
  return op?.tool === 'smart' && state.insertAfterId == null ? op : undefined;
}

/** Store a finished selection. The target was bound when its prompts were created. */
export async function saveSmartResult(session: GestureSession, state: MaskState, dispatch: Dispatch,
  isCurrent: () => boolean) {
  const target = session.targetId;
  const original = target == null ? undefined : selectedSmart(state);
  if (target != null && original?.id !== target) return;
  const geometry = await session.finish();
  if (!geometry || !isCurrent()) return;
  dispatch({ type: 'commit', replaceId: original?.id, liveSmart: !original || original.id === state.liveSmartId,
    op: { ...geometry, mode: original?.mode ?? state.tools.mode, featherPx: original?.featherPx ?? state.tools.featherPx.smart } });
}

/** Gestures run in input order. A new point/box gets its own independent prompt list. */
export async function applySmartGesture(session: GestureSession, input: SmartGesture, getState: () => MaskState,
  dispatch: Dispatch, isCurrent: () => boolean = () => true) {
  if (!isCurrent() || session.snapshot().stage !== 'ready') return;
  const fresh = input.kind === 'box' || input.kind === 'point';
  if (fresh) {
    if (session.snapshot().dirty) {
      await saveSmartResult(session, getState(), dispatch, isCurrent);
      if (!isCurrent()) return;
    }
    session.clear();
  } else if (!session.snapshot().count) return;

  if (input.kind === 'box') session.box(input.box, input.view);
  else if (input.kind === 'candidate') session.selectCandidate(input.candidate);
  else session.pick(input.point, input.kind !== 'negative', input.view);
  await session.settled();
  if (!isCurrent() || !session.snapshot().dirty || session.snapshot().hasMask === false) return;

  const state = getState();
  // Explicitly selecting an existing row opens a draft; confirming groups those refinements into one edit.
  if (session.targetId == null || session.targetId === state.liveSmartId)
    await saveSmartResult(session, state, dispatch, isCurrent);
}
