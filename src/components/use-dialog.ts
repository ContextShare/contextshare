'use client';

import { useEffect, useRef, type SyntheticEvent } from 'react';

/** Keep native keyboard focus trapping and let each editor guard unsaved work. */
export function useDialog(close: () => void, busy = false) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (!document.hidden && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  function onCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!busy) close();
  }
  return { ref, onCancel };
}
