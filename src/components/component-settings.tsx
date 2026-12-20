'use client';

import type { ComponentId } from '@/lib/component-contract';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { SettingHelp } from './setting-row';
import { components } from './component-navigation';
import { SearchIndexStatus } from '@features/search/widgets';
import { StorageSettings } from '@features/artifacts/storage';
import { refreshComponentSettings, setComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

const labels: Record<ComponentId, [string, string]> = {
  contextapproval: ['Approvals', 'Review questions and send decisions to waiting agents. Turning this off returns unanswered questions to the agent for local review.'],
  contextartifacts: ['Artifacts', 'Edit private task files, browse attachments and see storage mappings.'],
  contextrules: ['Conditional Rules', 'Manage project and task instructions and preview rules by file path.'],
  contextsearch: ['Search', 'Add OpenSearch results to page find and inspect indexing status.'],
  contextstats: ['Stats', 'Browse the task forest and compare sessions, action times and token trends by project.'],
};

export function ComponentSettingsPanel({ selected }: { selected?: ComponentId }) {
  const { settings, saving, failed } = useComponentSettingsState();
  const ready = !!settings || !!failed;

  const current = components.find(entry => entry.id === selected);
  const active = settings?.components.find(entry => entry.id === selected)?.enabled;
  const name = current ? current.label + ' settings' : 'Components';
  const open = current && active && (settings?.editable || !current.personal);
  return <div className="min-w-0 space-y-6">
    <section aria-labelledby="components-heading"
      className="min-w-0 scroll-mt-20 rounded-xl border border-slate-200 bg-white px-4 pt-4 sm:px-5 sm:pt-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 id="components-heading" className="text-xl font-semibold">{name}</h1>
        {current && open && <Link href={current.href}
          className="inline-flex items-center gap-1 text-sm font-medium text-sky-700 hover:underline dark:text-sky-300">
          Open {current.label}<ArrowUpRight size={15} aria-hidden />
        </Link>}
      </div>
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
          {settings.components.filter(item => !selected || item.id === selected).map(({ id, available, enabled }) => {
            const [label, description] = labels[id];
            const control = 'component-' + id;
            return <li key={id} className="relative flex items-start gap-3 py-4 text-sm">
              <input type="checkbox" id={control} aria-describedby={control + '-detail ' + control + '-state'}
                checked={enabled} disabled={!settings.editable || !available} aria-disabled={saving ? true : undefined}
                onChange={event => setComponentEnabled(id, event.currentTarget.checked)}
                className="order-last mt-1 h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-slate-300 p-0.5 before:block before:size-5 before:rounded-full before:bg-white before:shadow before:transition-transform checked:bg-primary-600 checked:before:translate-x-5 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-600 dark:checked:bg-primary-500" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span><label className="font-semibold" htmlFor={control}>{label}</label><SettingHelp label={label} help={description}/></span>
                  <span id={control + '-state'} aria-live="polite" className="text-xs text-slate-600 dark:text-slate-300">
                    {!available ? 'Disabled by server' : saving === id ? 'Saving…' : enabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                <div id={control + '-detail'} className="mt-1 text-slate-600 dark:text-slate-300">
                  <p>{description}</p>
                  {!current && <a href={'#'+components.find(item => item.id === id)!.href.slice(1)}
                    className="mt-1 inline-flex items-center text-sm font-medium text-sky-700 hover:underline dark:text-sky-300">
                    {label} settings<ChevronRight size={15} aria-hidden />
                    </a>}
                  {selected === 'contextstats' && <p className="mt-2">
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
    {current && settings && <ComponentDetails id={current.id} enabled={!!active} personal={settings.editable} />}
  </div>;
}

function ComponentDetails({id, enabled, personal}: {id: ComponentId; enabled: boolean; personal: boolean}) {
  if (id === 'contextartifacts') return enabled && personal ? <StorageSettings /> : null;
  const details: Record<Exclude<ComponentId, 'contextartifacts'>, [string,string]> = {
    contextapproval: ['Decision alerts','The bell shows new requests in PCP. Choose whether to send a reminder by email or to each Bark device. Reading an alert leaves the decision open.'],
    contextsearch: ['Navigation search', enabled
      ? 'The search box finds text on the current page and adds matches from OpenSearch for sessions you can access.'
      : 'The search box finds text on the current page. Enable Search to include results from OpenSearch.'],
    contextstats: ['Session measurements','The timeline uses recorded events from enrolled clients. Missing time is unmeasured. Changing this view leaves the recording preference on each device intact.'],
    contextrules: ['Prompt sources','Review repository instructions in the project library. Select a task to see the instructions it inherits. File conditions match repository-relative names without opening any files.'],
  };
  const [heading,copy] = details[id];
  const destination = id === 'contextapproval' && personal ? ['#notifications','Choose notification events']
    : id === 'contextstats' && personal ? ['#installed-plugins','Manage connections']
    : id === 'contextrules' && enabled && personal ? ['/rules','Review project rules'] : null;
  return <>
    <section className="space-y-2 text-sm">
      <h2 className="text-lg font-semibold">{heading}</h2>
      <p className="max-w-prose leading-6 text-slate-600 dark:text-slate-300">{copy}</p>
      {destination && <a href={destination[0]} className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline dark:text-sky-300">
        {destination[1]}<ChevronRight size={14} aria-hidden />
      </a>}
    </section>
    {id === 'contextsearch' && enabled && <SearchIndexStatus />}
  </>;
}
