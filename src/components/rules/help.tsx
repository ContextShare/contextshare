'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { button, focus, primary } from './styles';

// A single inline trigger works with mouse, keyboard and touch. Keep the
// description outside any scrollable prompt so it can wrap to the viewport
// without being clipped or becoming part of the prompt's selectable text.
type HelpProps = {
  name: string;
  children: ReactNode;
  label?: string;
  mode?: { selected: boolean; choose: () => void };
};

export function Help({ name, label, children, mode }: HelpProps) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const leave = useRef<number>();
  const [open, setOpen] = useState<'preview' | 'pinned'>();
  const stay = useCallback(() => window.clearTimeout(leave.current), []);
  function show() {
    stay();
    setOpen(value => value ?? 'preview');
  }
  const dismiss = useCallback(() => {
    stay();
    setOpen(undefined);
  }, [stay]);
  function away() {
    if (!open) return;
    stay();
    leave.current = window.setTimeout(() => {
      if (document.activeElement !== anchor.current) setOpen(value => value === 'preview' ? undefined : value);
    }, 150);
  }
  useEffect(() => {
    const trigger = anchor.current, panel = popover.current;
    if (!open || !trigger || !panel) return;
    const prompt = trigger.closest('pre');
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const bounds = prompt?.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = window.innerHeight;
      if (rect.bottom < 0 || rect.top > height ||
          (bounds && (rect.bottom < bounds.top || rect.top > bounds.bottom))) return dismiss();
      const below = height - rect.bottom - 12;
      const above = rect.top - 12;
      panel.style.maxHeight = Math.max(64, Math.max(above, below)) + 'px';
      panel.style.left = Math.max(8, Math.min(rect.left, width - panel.offsetWidth - 8)) + 'px';
      panel.style.top = (below >= panel.offsetHeight || below >= above
        ? rect.bottom + 4 : Math.max(8, rect.top - panel.offsetHeight - 4)) + 'px';
      panel.style.visibility = 'visible';
    };
    const outside = (event: Event) => {
      const node = event.target;
      if (!(node instanceof Element) || trigger.contains(node) || panel.contains(node)) return;
      if (event.type !== 'pointerover' || node.closest('[data-rule-help]')) dismiss();
    };
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      // First Escape dismisses help. The next can return to the task tree.
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
    position();
    document.addEventListener('keydown', escape, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('pointerover', outside, true);
    document.addEventListener('focusin', outside, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      stay();
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('pointerover', outside, true);
      document.removeEventListener('focusin', outside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, dismiss, stay]);

  return <>
    <button type="button" ref={anchor} data-rule-help="" aria-label={name}
      aria-describedby={open ? id : undefined} aria-expanded={mode ? undefined : !!open} aria-pressed={mode?.selected}
      className={mode ? (mode.selected ? primary : button) :
        (label ? 'flex min-h-11 w-full select-none items-center justify-between gap-2 rounded-t-md px-3 py-2 text-left font-sans text-xs font-semibold leading-5 hover:bg-black/5 dark:hover:bg-white/10' :
        'inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-sky-800 hover:bg-sky-100 dark:text-sky-300 dark:hover:bg-sky-900') + focus}
      onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }}
      onPointerLeave={away} onFocus={show} onBlur={away}
      onKeyDown={event => {
        if (!open || !popover.current || !['ArrowUp','ArrowDown','PageUp','PageDown'].includes(event.key)) return;
        if (popover.current.scrollHeight <= popover.current.clientHeight) return;
        event.preventDefault();
        const amount = event.key.startsWith('Page') ? popover.current.clientHeight * 0.8 : 50;
        popover.current.scrollBy(0, event.key.endsWith('Up') ? -amount : amount);
      }}
      onClick={() => {
        if (mode) {
          dismiss();
          mode.choose();
        } else {
          stay();
          setOpen(value => value === 'pinned' ? undefined : 'pinned');
        }
      }}>
      {mode ? name : label ? <>
        <span aria-hidden data-label={label} className="line-clamp-2 min-w-0 whitespace-normal [overflow-wrap:anywhere] before:content-[attr(data-label)]" />
        <Info size={16} className="shrink-0" aria-hidden />
      </> : <Info size={17} aria-hidden />}
    </button>
    {open && createPortal(<div ref={popover} id={id} role="tooltip" style={{visibility: 'hidden'}}
      className="fixed z-[90] w-[calc(100vw_-_1rem)] max-w-sm space-y-2 overflow-y-auto overscroll-contain rounded-lg border border-slate-300 bg-white p-3 text-sm leading-5 text-slate-900 shadow-xl [overflow-wrap:anywhere] dark:border-slate-600 dark:bg-slate-800 dark:text-slate-50"
      onPointerEnter={stay} onPointerLeave={away}>
      {children}
    </div>, document.body)}
  </>;
}
