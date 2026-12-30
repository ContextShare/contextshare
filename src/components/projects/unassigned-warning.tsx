'use client';

import Link from 'next/link';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TaskItem } from '@/lib/task-types';
import { unassignedTasks } from './assignment-options';

/** Read the first successful board snapshot once. Sorting and live updates never restart the timer. */
export function UnassignedWarning({tasks}: {tasks: TaskItem[]}) {
  const [count] = useState(() => unassignedTasks(tasks).length);
  const [fading, fade] = useState(false);
  const [hidden, hide] = useState(!count);
  useEffect(() => {
    if (!count) return;
    const start = window.setTimeout(() => fade(true), 3000);
    const end = window.setTimeout(() => hide(true), 3200);
    return () => { window.clearTimeout(start); window.clearTimeout(end); };
  }, [count]);
  if (hidden) return null;
  return <div role="status" aria-live="polite"
    className={'pointer-events-none fixed bottom-[calc(1rem+var(--pcp-nav-bottom))] right-4 z-30 flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 shadow-lg transition-opacity duration-200 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100 ' +
      (fading ? 'opacity-0' : 'opacity-100')}>
    <TriangleAlert size={16} aria-hidden className="shrink-0" />
    <span>{count} {count === 1 ? 'task has' : 'tasks have'} no project.{' '}
      <Link href="/settings#projects" prefetch={false} className="pointer-events-auto font-medium underline underline-offset-2">
        Review in Settings
      </Link>
    </span>
  </div>;
}
