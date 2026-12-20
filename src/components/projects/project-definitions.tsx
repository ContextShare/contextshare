'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, FolderGit2, RotateCw } from 'lucide-react';
import { BulkTable } from '@cdk/bulk-table';
import { button, control, link, panel, quiet } from '@cdk/styles';
import { uiAuthHeaders } from '@/lib/client-auth';
import { KIND_LABEL, type ProjectSummary } from './types';

export function ProjectDefinitions() {
  const [open, toggle] = useState(false);
  const [refresh, reload] = useState(0);
  const [rows, setRows] = useState<ProjectSummary[]>();
  const [query, change] = useState('');
  const [failed, fail] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fail(false);
    setRows(undefined);
    const headers = uiAuthHeaders();
    fetch('/api/v1/projects', {headers, signal:controller.signal, cache:'no-store', redirect:'error'})
      .then(async response => {
        if (!response.ok) throw new Error();
        const {projects} = await response.json();
        const current = uiAuthHeaders();
        if (!Array.isArray(projects) || current.Authorization!==headers.Authorization ||
            current['X-PCP-CSRF']!==headers['X-PCP-CSRF']) throw new Error();
        if (!controller.signal.aborted) setRows(projects);
      })
      .catch(() => { if (!controller.signal.aborted) fail(true); });
    return () => controller.abort();
  }, [open,refresh]);

  const term = query.toLowerCase().trim();
  const matches = rows?.filter(p => [p.display_name,p.canonical_key,p.id,...p.git_remotes]
    .some(value => value.toLowerCase().includes(term)));

  return <section aria-label="Project definitions" className={panel+' my-3 text-sm'}>
    <button className="flex min-h-12 w-full items-center gap-2 rounded-xl px-3 py-2 text-left"
      type="button" aria-expanded={open} aria-controls={id} onClick={() => {setRows(undefined); toggle(!open);}}>
      <FolderGit2 size={18} aria-hidden className="shrink-0" />
      <span className="flex flex-1 flex-wrap items-center gap-x-3">
        <span className="font-semibold">Project definitions</span>
        <span className={quiet+' text-xs'}>Names, Git remotes, directories and project prompts</span>
      </span>
      <ChevronDown aria-hidden size={16} className={open ? 'rotate-180' : ''} />
    </button>
    <div id={id} hidden={!open} className="space-y-3 px-3 pb-3">
      {open && <>
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Filter project definitions" placeholder="Find by project name, ID or remote"
            value={query} onChange={event => change(event.target.value)} className={control+' flex-1 basis-44'} />
          <button type="button" className={button} onClick={() => reload(n=>n+1)}>
            <RotateCw size={15} aria-hidden /> Refresh
          </button>
        </div>
        {failed ? <p role="alert">Unable to load project definitions. Check your sign-in and refresh this list.</p>
          : !matches ? <p role="status">Loading projects…</p>
          : <BulkTable key={term} label="Project definitions" rows={matches} rowId={row=>row.id}
            rowLabel={row=>row.display_name} pageSize={12}
            operations={[{id:'copy',label:'Copy project IDs',run:async selected => {
              await navigator.clipboard.writeText(selected.map(row=>row.id).join('\n'));
              return {keepSelection:true,message:'Copied '+selected.length+' project IDs.'};
            }}]}
            className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]"
            columns={[
              {key:'name',header:'Project',className:'p-2'},
              {key:'checkouts',header:'Directories',className:'hidden p-2 sm:table-cell sm:w-1/4'},
              {key:'sessions',header:'Sessions',className:'hidden w-20 text-right md:table-cell'},
              {key:'actions',header:'Definition',className:'w-20 p-2 text-right sm:w-28'},
            ]}
            renderCells={row=>{
              const href = '/projects/'+encodeURIComponent(row.id);
              return <>
                <th scope="row" className="p-2 text-left font-normal">
                  <Link className={link} href={href}>{row.display_name}</Link>
                  {row.archived && <span className={quiet+' ml-2'}>Archived</span>}
                  <span className={quiet+' block break-all text-xs'}>{row.git_remotes[0] ?? row.canonical_key}
                    {row.git_remotes.length>1 && ' +'+(row.git_remotes.length-1)}</span>
                  <span className={quiet+' block text-xs md:hidden'}>{row.session_count} sessions
                    <span className="sm:hidden"> · {row.workspace_count} directories</span></span>
                </th>
                <td className="hidden p-2 text-xs sm:table-cell">{row.workspace_count}
                  <span className={quiet+' block'}>{row.device_kinds.map(kind=>KIND_LABEL[kind] ?? kind).join(', ')}</span>
                </td>
                <td className="hidden text-right tabular-nums md:table-cell">{row.session_count}</td>
                <td className="p-2 text-right">
                  <Link className={link+' inline-flex min-h-10 items-center'} href={href+(row.editable ? '#definition' : '')}
                    aria-label={(row.editable ? 'Edit ' : 'View ')+row.display_name}>{row.editable ? 'Edit' : 'View'}</Link>
                </td>
              </>;
            }}
          />}
      </>}
    </div>
  </section>;
}
