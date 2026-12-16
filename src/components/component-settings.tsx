'use client';

import { useEffect } from 'react';
import type { ComponentId } from '@/lib/component-contract';
import { refreshComponentSettings, setComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

const labels: Record<ComponentId, [string, string]> = {
  contextapproval: ['Approvals', 'Review questions and send decisions to waiting agents. Turning this off returns unanswered questions to the agent for local review.'],
  contextartifacts: ['Artifacts', 'Edit private task files, browse attachments and see storage mappings.'],
  contextrules: ['Conditional Rules', 'Manage project and task instructions and preview rules by file path.'],
  contextsearch: ['Search', 'Add OpenSearch results to page find and inspect indexing status.'],
  contextstats: ['Stats', 'Browse the task forest and compare sessions, action times and token trends by project.'],
};

export function ComponentSettingsPanel() {
  const { settings, saving, failed } = useComponentSettingsState();
  const ready = !!settings || !!failed;
  useEffect(() => {
    if (ready && window.location.hash === '#components') {
      document.getElementById('components')?.scrollIntoView({ block: 'start' });
    }
  }, [ready]);

  return (
    <section id="components" aria-labelledby="components-heading"
      className="scroll-mt-20 rounded-md border border-slate-200 bg-white p-5 shadow-soft dark:border-slate-800 dark:bg-slate-900">
      <h2 id="components-heading" className="text-lg font-semibold">Components</h2>
      {!ready && <p role="status" className="mt-2 text-sm">Loading component settings…</p>}
      {failed && <div role="alert" className="mt-2 text-sm">
        Component settings are unavailable.
        <button type="button" onClick={refreshComponentSettings}
          className="ml-2 rounded px-2 py-1 font-medium text-sky-700 hover:underline dark:text-sky-300">Retry</button>
      </div>}
      {settings && <>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {settings.editable ? 'Choose the tools you use across your account. Changes save automatically. Turning a component off keeps your stored data.'
            : 'These are the server defaults. Sign in with a personal account to change your preferences.'}
        </p>
        <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800">
          {settings.components.map(({ id, available, enabled }) => {
            const [label, description] = labels[id];
            const control = 'component-' + id;
            return <li key={id} className="flex items-start gap-3 py-4 text-sm">
              <input type="checkbox" id={control} aria-describedby={control + '-detail ' + control + '-state'}
                checked={enabled} disabled={!settings.editable || !available} aria-disabled={saving ? true : undefined}
                onChange={event => setComponentEnabled(id, event.currentTarget.checked)}
                className="h-5 w-5 shrink-0 accent-sky-600 focus-visible:outline-offset-2 disabled:cursor-not-allowed" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <label className="font-semibold" htmlFor={control}>{label}</label>
                  <span id={control + '-state'} aria-live="polite" className="text-xs text-slate-600 dark:text-slate-300">
                    {!available ? 'Disabled by server' : saving === id ? 'Saving…' : enabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                <div id={control + '-detail'} className="mt-1 text-slate-600 dark:text-slate-300">
                  <p>{description}</p>
                  {id === 'contextstats' && <p className="mt-2">
                    Codex also needs permission on each device to share measurements. From the installed adapter, run{' '}
                    <code className="break-words text-xs">node bin/pcp-instance.mjs stats on</code>.
                    Use <code className="text-xs">stats off</code> to stop uploads from that device.
                  </p>}
                </div>
              </div>
            </li>;
          })}
        </ul>
      </>}
    </section>
  );
}
