'use client';

import { Info } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

const opening = 'contextshare:open-help';

export function ContextHelp({ label, help, text = false }: { label: string; help: string; text?: boolean }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const dismissTap = useRef(false);
  const [open, setOpen] = useState(false);
  function show() {
    if (open) return;
    document.dispatchEvent(new Event(opening));
    setOpen(true);
  }

  useEffect(() => {
    const button = trigger.current;
    const bubble = tip.current;
    if (!open || !button || !bubble) return;
    // The browser's top layer escapes clipping in the timeline and scrollable
    // tables while retaining the DOM relationship to the triggering control.
    if (typeof bubble.showPopover === 'function' && !bubble.matches(':popover-open')) {
      bubble.popover = 'manual';
      bubble.showPopover();
    }
    const place = () => {
      const box = button.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom <= 0 || box.right <= 0 ||
          box.top >= window.innerHeight || box.left >= document.documentElement.clientWidth) {
        close();
        return;
      }
      const { width, height } = bubble.getBoundingClientRect();
      const left = Math.min(box.left + (box.width - width) / 2, document.documentElement.clientWidth - width - 8);
      const below = window.innerHeight - box.bottom;
      const top = below < height + 8 && box.top > below ? box.top - height : box.bottom;
      bubble.style.left = Math.max(8, left) + 'px';
      bubble.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px';
      bubble.style.visibility = 'visible';
    };
    function close() { setOpen(false); }
    const outside = (event: Event) => {
      if (event.target instanceof Node && !button.contains(event.target) && !bubble.contains(event.target)) close();
    };
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener(opening, close);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener(opening, close);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, help]);

  return <span className={'inline-flex align-middle ' + (text ? 'min-w-0 max-w-full' : 'shrink-0')}
    onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse' && document.activeElement !== trigger.current) setOpen(false);
    }}>
    <button type="button" ref={trigger} aria-label={text ? undefined : 'About ' + label}
      aria-describedby={open ? id : undefined}
      className={text ? 'min-w-0 rounded py-1 text-left text-sky-800 underline decoration-dotted underline-offset-4 [overflow-wrap:anywhere] dark:text-sky-300'
        : 'inline-flex size-6 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-sky-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-200'}
      onFocus={show} onBlur={() => setOpen(false)}
      onPointerDown={event => {
        // A tap can focus the button before click. Use its state at pointerdown.
        dismissTap.current = event.pointerType !== 'mouse' && open;
      }}
      onClick={event => {
        if (event.detail && dismissTap.current) setOpen(false);
        else show();
        dismissTap.current = false;
      }}>
      {text ? label : <Info size={14} aria-hidden />}
    </button>
    {open && <span ref={tip} role="tooltip" id={id}
      className="invisible fixed inset-auto z-50 m-0 max-h-[calc(100dvh-1rem)] w-64 max-w-[calc(100vw-1rem)] overflow-auto whitespace-normal rounded-lg border-0 bg-slate-900 px-3 py-2 text-left text-xs font-normal leading-5 tracking-normal text-white shadow-lg [overflow-wrap:anywhere] dark:bg-slate-100 dark:text-slate-950">
      {help}
    </span>}
  </span>;
}
