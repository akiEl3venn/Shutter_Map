import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { MaskOp } from '../contracts.ts';
import type { MaskState, MaskAction } from './maskEditor.ts';
import { strings as s } from './strings.ts';

const tools = { pen: s.maskPen, brush: s.maskBrush, lasso: s.maskLasso, smart: s.maskSmart };
const modes = { add: s.maskAdd, subtract: s.maskSubtract, intersect: s.maskIntersect };
const icons = {
  pen: 'M3 20l2-9 9-8 7 7-8 9-10 1zm0 0 8-8m-6-1 8 8',
  lasso: 'M8 16c-3-1-5-3-5-6 0-4 4-7 9-7s9 3 9 7-4 7-9 7c-3 0-5-1-5-3s3-2 3 0c0 3-4 4-2 6 1 1 3 1 4 0',
  brush: 'M9 13 18 3c2-1 4 1 3 3l-9 10m-3-3c-5 0-3 5-6 7 5 2 10 0 9-4z',
  smart: 'M9 4l2.1 5.9L17 12l-5.9 2.1L9 20l-2.1-5.9L1 12l5.9-2.1L9 4zm10-2 1.1 3L23 6l-2.9 1.1L19 10l-1.1-2.9L15 6l2.9-1z',
};

function ToolIcon({ tool }: { tool: MaskOp['tool'] }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={icons[tool]} /></svg>;
}

interface Target { maskId: number; opId?: number }
interface Menu extends Target { x: number; y: number; trigger: HTMLElement }
interface Command { label: string; run: () => void }

function MenuList({ menu, commands, close }: { menu: Menu; commands: Command[]; close: () => void }) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = popup.current!;
    element.style.left = Math.max(4, Math.min(menu.x, innerWidth - element.offsetWidth - 4)) + 'px';
    element.style.top = Math.max(4, Math.min(menu.y, innerHeight - element.offsetHeight - 4)) + 'px';
    element.querySelector('button')?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!popup.current?.contains(e.target as Node) && !menu.trigger.contains(e.target as Node)) close();
    }
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [menu, close]);
  function restore() { close(); menu.trigger.focus({ preventScroll: true }); }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      restore();
      return;
    }
    const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = ({ ArrowDown: (index + 1) % buttons.length, ArrowUp: (index - 1 + buttons.length) % buttons.length,
      Home: 0, End: buttons.length - 1 } as Record<string, number>)[e.key];
    if (next !== undefined) { e.preventDefault(); buttons[next].focus(); }
  }
  return createPortal(<div role="menu" aria-label={s.maskTitle} className="mask-menu" ref={popup}
    onKeyDown={navigate} onContextMenu={e => e.preventDefault()}>
    {commands.map(command => <button type="button" role="menuitem" tabIndex={-1} key={command.label}
      onClick={() => { restore(); command.run(); }}>{command.label}</button>)}
  </div>, document.body);
}

function Rename({ name, save, cancel }: { name: string; save: (value: string) => void; cancel: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  function finish(commit: boolean) {
    if (done.current) return;
    done.current = true;
    const value = input.current!.value.trim();
    if (commit && value && value !== name) save(value);
    else cancel();
  }
  return <input className="mask-rename" ref={input} type="text" aria-label={s.maskName}
    defaultValue={name} onBlur={() => finish(true)} onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.stopPropagation(); e.preventDefault(); finish(e.key === 'Enter');
      }
    }} />;
}

export function MaskPanel({ state, edit }: { state: MaskState; edit: (action: MaskAction) => void }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  function open(target: Target, trigger: HTMLElement, position?: { x: number; y: number }) {
    const box = trigger.getBoundingClientRect();
    setMenu({ ...target, trigger, x: position?.x ?? box.left, y: position?.y ?? box.bottom });
  }
  function context(target: Target, e: MouseEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('input')) return;
    e.preventDefault();
    open(target, e.currentTarget.querySelector('button:last-of-type')!, { x: e.clientX, y: e.clientY });
  }
  function keyboard(target: Target, e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
    e.stopPropagation(); e.preventDefault(); open(target, e.target as HTMLElement);
  }
  function more(target: Target, name: string) {
    const expanded = menu?.maskId === target.maskId && menu.opId === target.opId;
    return <button className="mask-more" type="button" aria-label={s.maskMore(name)} aria-haspopup="menu"
      aria-expanded={expanded} onClick={e => expanded ? setMenu(null) : open(target, e.currentTarget)}>⋯</button>;
  }
  const group = state.mask.find(layer => layer.id === menu?.maskId);
  let commands: Command[] = [];
  if (menu && group) {
    const { maskId, opId } = menu;
    if (opId === undefined) {
      commands = [
        { label: s.maskRename, run: () => setRenaming(maskId) },
        { label: s.maskDuplicate, run: () => edit({ type: 'duplicateMask', maskId }) },
        { label: s.maskDuplicateInverse, run: () => edit({ type: 'duplicateMask', maskId, invert: true }) },
        { label: s.maskInvert, run: () => edit({ type: 'invertMask', maskId }) },
        { label: group.hidden ? s.maskUnhide : s.maskHide, run: () => edit({ type: 'hideMask', maskId }) },
        { label: s.maskDelete, run: () => edit({ type: 'deleteMask', maskId }) },
      ];
    } else {
      commands = [
        { label: s.maskDuplicate, run: () => edit({ type: 'duplicateOp', maskId, opId }) },
        { label: s.maskInvert, run: () => edit({ type: 'invertOp', maskId, opId }) },
        { label: s.maskIntersectAfter, run: () => edit({ type: 'intersectAfter', maskId, opId }) },
        { label: s.maskDelete, run: () => edit({ type: 'deleteOp', maskId, opId }) },
      ];
    }
  }
  return <section className="mask-panel mask-list-panel" aria-label={s.maskTitle}>
    <header><h2>{s.maskTitle}</h2><button type="button" className="secondary"
      onClick={() => edit({ type: 'newMask' })}>{s.maskNew}</button></header>
    {state.mask.map(layer => {
      const target = { maskId: layer.id };
      const active = state.selectedMaskId === layer.id;
      return <div key={layer.id} className={'mask-group' + (active ? ' active' : '')}>
        <div className="mask-row mask-group-row" onContextMenu={e => context(target, e)} onKeyDown={e => keyboard(target, e)}>
          {renaming === layer.id ? <Rename name={layer.name} cancel={() => setRenaming(null)}
            save={name => { edit({ type: 'renameMask', ...target, name }); setRenaming(null); }} />
            : <button type="button" className="mask-label" aria-pressed={active && state.selectedOpId == null}
              onClick={() => edit({ type: 'select', ...target })}>
              <span className="mask-name">{layer.name}</span>
              {layer.inverted && <small>{s.maskInverted}</small>}{layer.hidden && <small>{s.maskHidden}</small>}
            </button>}
          {more(target, layer.name)}
        </div>
        {layer.components.map(op => {
          const row = { ...target, opId: op.id };
          return <Fragment key={op.id}><div className="mask-row mask-component"
            onContextMenu={e => context(row, e)} onKeyDown={e => keyboard(row, e)}>
            <button type="button" className="mask-label" aria-pressed={active && state.selectedOpId === op.id}
              onClick={() => edit({ type: 'select', ...row })}>
              <ToolIcon tool={op.tool} /><span>{tools[op.tool]}</span><small>{modes[op.mode]}</small>
              {op.inverted && <small>{s.maskInverted}</small>}
            </button>{more(row, tools[op.tool])}
          </div>
          {active && state.insertAfterId === op.id && <p className="mask-insert-hint" role="status">{s.maskInsertHint}</p>}
          </Fragment>;
        })}
        {active && !layer.components.length && <p className="muted mask-empty">{s.maskEmpty}</p>}
      </div>;
    })}
    {menu && commands.length > 0 && <MenuList menu={menu} commands={commands} close={() => setMenu(null)} />}
  </section>;
}
