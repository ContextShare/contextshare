'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { RotateCw } from 'lucide-react';
import { BulkTable } from '@cdk/bulk-table';
import { button, control, link, panel, quiet } from '@cdk/styles';
import { approvalFolderLink } from '@/lib/artifact-preview';
import { uiAuthHeaders, type SignedInUser } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import { KIND_LABEL, projectRulesHref, type ProjectSummary } from './types';
import { projectScope } from './assignment-options';

export function ProjectApprovalLink({project, user}: {project:ProjectSummary; user:SignedInUser}) {
  const approval = useComponentEnabled('contextapproval');
  const artifacts = useComponentEnabled('contextartifacts');
  if (!approval || !artifacts || user.method !== 'oidc' || !project.editable ||
      project.archived || project.owner_user_id !== user.user_id) return null;
  return <Link className={link+' inline-flex min-h-10 items-center'} prefetch={false}
    href={approvalFolderLink({project:project.id})} aria-label={'Approval previews for '+project.display_name}>
    Approval previews
  </Link>;
}

export function ProjectDefinitions({user}: {user: SignedInUser}) {
  const rules = useComponentEnabled('contextrules');
  const [refresh, reload] = useState(0);
  const [rows, setRows] = useState<ProjectSummary[]>();
  const [query, change] = useState('');
  const [failed, fail] = useState(false);
  useEffect(() => {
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
  }, [refresh]);

  const term = query.toLowerCase().trim();
  const matches = rows?.filter(p => [p.display_name,p.canonical_key,p.id,projectScope(p),...p.git_remotes]
    .some(value => value?.toLowerCase().includes(term)));

  return <section aria-label="Project definitions" className={panel+' space-y-3 p-3 text-sm'}>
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
          {key:'checkouts',header:'Scope',className:'hidden p-2 sm:table-cell sm:w-1/4'},
          {key:'sessions',header:'Sessions',className:'hidden w-20 text-right md:table-cell'},
          {key:'actions',header:'Actions',className:'w-20 p-2 text-right sm:w-28'},
        ]}
        renderCells={row=>{
          const href = '/projects/'+encodeURIComponent(row.id);
          const editable = row.editable && user.method !== 'recovery';
          const prompt = rules && projectRulesHref(row, user);
          return <>
            <th scope="row" className="p-2 text-left font-normal">
              <Link className={link} href={href}>{row.display_name}</Link>
              {row.archived && <span className={quiet+' ml-2'}>Archived</span>}
              <span className={quiet+' block break-all text-xs'}>{row.maintenance_device_id || row.git_remotes[0] || row.canonical_key}
                {row.git_remotes.length>1 && ' +'+(row.git_remotes.length-1)}</span>
              <span className={quiet+' block text-xs md:hidden'}>{row.session_count} sessions
                <span className="sm:hidden"> · {row.maintenance_device_id ? 'Local only · All local drives' : row.workspace_count+' directories'}</span></span>
            </th>
            <td className="hidden p-2 text-xs sm:table-cell">{row.maintenance_device_id ? 'Local only · All local drives' : <>
              {row.workspace_count} {row.workspace_count === 1 ? 'directory' : 'directories'}
              <span className={quiet+' block'}>{row.device_kinds.map(kind=>KIND_LABEL[kind] ?? kind).join(', ')}</span></>}
            </td>
            <td className="hidden text-right tabular-nums md:table-cell">{row.session_count}</td>
            <td className="p-2 text-right">
              <div className="flex flex-wrap items-center justify-end gap-x-4">
                {prompt && <Link className={link+' inline-flex min-h-10 items-center'} href={prompt}
                  prefetch={false} aria-label={'Rules for '+row.display_name}>Rules</Link>}
                <ProjectApprovalLink project={row} user={user} />
                <Link className={link+' inline-flex min-h-10 items-center'} href={href+(editable ? '#definition' : '')}
                  aria-label={(editable ? 'Edit ' : 'View ')+row.display_name}>{editable ? 'Edit' : 'View'}</Link>
              </div>
            </td>
          </>;
        }}
      />}
  </section>;
}
