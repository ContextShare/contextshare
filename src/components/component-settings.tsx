'use client';

import type { ComponentId } from '@/lib/component-contract';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { SettingHelp } from './setting-row';
import { components } from './component-navigation';
import { StorageSettings } from '@features/artifacts/storage';
import { refreshComponentSettings, setComponentEnabled, useComponentSettingsState } from '@/lib/use-component-settings';

export function ComponentSettingsPanel({ selected }: { selected?: ComponentId }) {
  const { settings, saving, failed } = useComponentSettingsState();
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
      {!settings && !failed && <p role="status" className="mt-2 text-sm">Loading component settings…</p>}
      {failed && <div role="alert" className="mt-2 text-sm">
        Component settings are unavailable.
        <button type="button" onClick={refreshComponentSettings}
          className="ml-2 rounded px-2 py-1 font-medium text-sky-700 hover:underline dark:text-sky-300">Retry</button>
      </div>}
      {settings && <>
        {!settings.editable && <p className="mt-1 text-sm">Sign in to change your preferences.</p>}
        <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-800">
          {settings.components.filter(item => !selected || item.id === selected).map(({ id, available, enabled }) => {
            const entry = components.find(item => item.id === id);
            if (!entry) return null;
            const {label,description,icon:Icon,href} = entry;
            const control = 'component-' + id;
            return <li key={id} className="relative flex items-start gap-3 py-4 text-sm">
              <input type="checkbox" id={control} aria-describedby={control + '-detail ' + control + '-state'}
                checked={enabled} disabled={!settings.editable || !available} aria-disabled={saving ? true : undefined}
                onChange={event => setComponentEnabled(id, event.currentTarget.checked)}
                className="order-last mt-1 h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-slate-300 p-0.5 before:block before:size-5 before:rounded-full before:bg-white before:shadow before:transition-transform checked:bg-primary-600 checked:before:translate-x-5 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-600 dark:checked:bg-primary-500" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1">
                    <Icon size={16} aria-hidden/>
                    <label className="font-semibold" htmlFor={control}>{label}</label>
                    <SettingHelp label={label} help={description+'. Turning this off keeps your data.'}/>
                  </span>
                  <span id={control + '-state'} aria-live="polite" className="text-xs text-slate-600 dark:text-slate-300">
                    {!available ? 'Disabled by server' : saving === id ? 'Saving…' : enabled ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                <span id={control + '-detail'} className="sr-only">{description}</span>
                {id==='contextapproval' && enabled && settings.editable &&
                  <p className="mt-1 text-xs">Turning off Approvals sends open questions back to their agents.</p>}
                {!current && <a href={'#'+href.slice(1)} aria-label={label+' settings'}
                  className="inline-flex min-h-9 items-center text-sky-700 hover:underline dark:text-sky-300">
                  Settings<ChevronRight size={15} aria-hidden/>
                </a>}
                {selected === 'contextstats' && enabled && <details className="mt-2">
                  <summary className="cursor-pointer">Device recording</summary>
                  <p className="mt-2">In the Codex adapter, run <code className="break-all">node bin/pcp-instance.mjs stats on</code>. Use <code>stats off</code> to stop sharing.</p>
                </details>}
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
  const destination = id === 'contextapproval' && personal ? ['#notifications','Choose notification events']
    : id === 'contextstats' && personal ? ['#installed-plugins','Manage connections']
    : id === 'contextsearch' && enabled ? ['#diagnostics','Check index health']
    : id === 'contextrules' && enabled && personal ? ['/rules','Review project rules'] : null;
  return destination && <a href={destination[0]} className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-sky-700 hover:underline dark:text-sky-300">
    {destination[1]}<ChevronRight size={14} aria-hidden />
  </a>;
}
