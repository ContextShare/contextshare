import { useEffect, useRef, useState } from 'react';
import { ArrowDown, Check, Pencil, X } from 'lucide-react';
import { Table, type Column } from '@cdk/table';
import { button, control, focus, hover, link, panel, quiet, selected } from '@cdk/styles';
import { canConfigure, connectionStatus, when, type Connection, type Editor, type Instance, type Release } from './connection';

const cell = 'px-3 py-3 sm:px-4';
const columns = (): Column[] => [
  { key: 'name', header: 'Connection', min: 144, className: cell },
  { key: 'status', header: 'Status', min: 120, className: cell + ' hidden w-36 lg:table-cell' },
  { key: 'sync', label: 'Last sync', min: 116, header: <span className="inline-flex items-center gap-1">Last sync <ArrowDown size={14} aria-hidden /></span>,
    className: cell + ' hidden w-36 sm:table-cell', sort: 'descending' },
  { key: 'actions', header: 'Actions', min: 138, className: cell + ' w-[7.5rem] text-right lg:w-52' },
];

function LastSync({ value }: { value: string | null }) {
  if (!value) return <>Never</>;
  const date = new Date(value);
  return <time title={when(value)} dateTime={value} className="tabular-nums">
    {date.toLocaleDateString(undefined, { dateStyle: 'medium' })}{' '}
    <span className={quiet + ' sm:block'}>{date.toLocaleTimeString(undefined, { timeStyle: 'short' })}</span>
  </time>;
}

function Status({ row }: { row: Connection }) {
  const status = connectionStatus(row);
  const dot = status === 'Connected' || status === 'Valid' || status === 'Active' ? 'bg-emerald-500' :
    status === 'Expired' || status === 'Offline' ? 'bg-amber-500' : 'bg-slate-400';
  return <div className="space-y-1 text-xs">
    <span className="inline-flex items-center gap-1.5 font-medium">
      <span className={dot + ' size-2 shrink-0 rounded-full'} />{status}
    </span>
    {'report' in row && !!row.report.sync_pending && <p className="text-amber-800 dark:text-amber-300">
      {row.report.sync_pending} pending {row.report.sync_pending === 1 ? 'failure' : 'failures'}
    </p>}
  </div>;
}

type Props = {
  instances: Connection[];
  release: Release | null;
  highlight: string | null;
  busy: boolean;
  editor: Editor | null;
  error: string;
  edit: (editor: Editor | null) => void;
  rename: (label: string) => void;
};

function Rename({ row, busy, error, edit, rename }: Pick<Props, 'busy' | 'error' | 'edit' | 'rename'> & { row: Instance }) {
  const [draft, setDraft] = useState(row.label);
  return <form className="space-y-1" onSubmit={event => { event.preventDefault(); rename(draft.trim()); }}
    onKeyDown={event => { if (event.key === 'Escape' && !busy) edit(null); }}>
    <input autoFocus required maxLength={80} aria-label="Connection name" className={control + ' w-full'}
      disabled={busy} value={draft} onChange={event => setDraft(event.target.value)} />
    <div className="flex gap-1">
      <button type="submit" className={button} aria-label="Save name" title="Save name"
        disabled={busy || !draft.trim() || draft.trim() === row.label}><Check size={15} aria-hidden /></button>
      <button type="button" className={button} aria-label="Cancel rename" title="Cancel rename"
        disabled={busy} onClick={() => edit(null)}><X size={15} aria-hidden /></button>
    </div>
    {error && <p role="alert" className="font-normal text-red-700 dark:text-red-300">{error}</p>}
  </form>;
}

export function ConnectionsTable({ instances, release, highlight, busy, editor, error, edit, rename }: Props) {
  const disabled = busy || editor?.mode === 'rename';
  const lastRename = useRef<string | null>(null);
  useEffect(() => {
    if (editor?.mode === 'rename') lastRename.current = editor.row.id;
    else if (!editor && !busy && lastRename.current) {
      document.getElementById(`plugin-${lastRename.current}`)?.querySelector('button')?.focus({ preventScroll: true });
      lastRename.current = null;
    }
  }, [editor, busy]);
  return <div className={panel + ' overflow-hidden'}>
    <Table label="Connections" storageKey="pcp_connections_columns" columns={columns()} busy={busy}
      caption="Most recent confirmed sync first. Web plugins show the last use of their import access."
      className="w-full table-fixed text-left text-sm"
      headClassName={quiet + ' bg-slate-50 text-xs dark:bg-slate-800'}
      bodyClassName="divide-y divide-slate-200 border-t border-slate-200 dark:divide-slate-700 dark:border-slate-700">
      {instances.map(row => {
        const active = row.id === highlight;
        const renaming = editor?.mode === 'rename' && editor.row.id === row.id;
        return <tr key={row.id} id={`plugin-${row.id}`} className={'scroll-mt-20 ' + (active ? selected : hover)}>
          <th scope="row" className={cell + ' space-y-1 font-normal [overflow-wrap:anywhere]'}>
            {active && <p className="text-xs font-semibold">Just added</p>}
            {'provider' in row ? <span className="font-semibold">{row.label}</span>
              : renaming ? <Rename row={editor.row} busy={busy} error={error} edit={edit} rename={rename} />
              : row.revoked ? <span className="font-semibold">{row.label}</span>
              : <button type="button" className={'inline-flex max-w-full items-center gap-1.5 text-left font-semibold hover:underline' + focus}
                disabled={disabled} aria-label={`Rename ${row.label}`} title="Rename connection" onClick={() => edit({ mode: 'rename', row })}>
                <span className="min-w-0">{row.label}</span><Pencil size={13} className={quiet + ' shrink-0'} aria-hidden />
              </button>}
            {'provider' in row ? <div className={quiet + ' text-xs'}>
              {row.name} · Web plugin
              <p>Created <LastSync value={row.created} /></p>
            </div> : <>
            <div className={quiet + ' text-xs'}>
              <span className="capitalize">{row.client_type}</span>
              {row.client_type !== 'manual' && <> · {row.report.plugin_version || 'Version unknown'}</>}
              {row.outdated && release && <> · <a className={link} href={release.url}>Update to {release.version}</a></>}
            </div>
            <p className={quiet + ' truncate font-mono text-xs'} title={row.device_id}>{row.device_id}</p>
            </>}
            <div className="lg:hidden"><Status row={row} /></div>
            <p className={quiet + ' text-xs sm:hidden'}>{'provider' in row
              ? <>Last used <LastSync value={row.last_seen_at} /></> : <>Last sync <LastSync value={row.last_confirmed_sync_at} /></>}</p>
          </th>
          <td className={cell + ' hidden lg:table-cell'}><Status row={row} /></td>
          <td className={cell + ' hidden text-xs sm:table-cell'}>{'provider' in row
            ? <><span className={quiet + ' block'}>Last used</span><LastSync value={row.last_seen_at} /></>
            : <LastSync value={row.last_confirmed_sync_at} />}</td>
          <td className={cell}>
            <div className="flex flex-wrap items-center justify-end gap-1 lg:gap-2">
              <button type="button" className={button} disabled={disabled} aria-haspopup="dialog"
                onClick={() => edit({ mode: 'settings', row })}>{canConfigure(row) ? 'Edit' : 'Details'}</button>
              {!row.revoked && <button type="button" className={'min-h-10 rounded-lg text-sm font-medium text-red-700 hover:underline disabled:opacity-50 dark:text-red-300 lg:px-2' + focus}
                disabled={disabled} aria-haspopup="dialog" onClick={() => edit({ mode: 'disconnect', row })}>Disconnect</button>}
            </div>
          </td>
        </tr>;
      })}
    </Table>
  </div>;
}
