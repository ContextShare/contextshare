'use client';

import Link from 'next/link';
import { BulkTable } from '@cdk/bulk-table';
import { link, panel, quiet } from '@cdk/styles';
import { approvalFolderLink } from '@/lib/artifact-preview';
import type { SignedInUser } from '@/lib/client-auth';
import { useComponentEnabled } from '@/lib/use-component-settings';
import { KIND_LABEL, projectRulesHref, type ProjectSummary } from './types';
import { projectScope } from './assignment-options';
import { AssignmentToolbar, reviewFailure, useAssignmentReview } from './assignment-review';

type Snapshot = { projects: ProjectSummary[] };
const failed = 'Unable to load project definitions. Check your sign-in and refresh this list.';
const source = {
  endpoint: '/api/v1/projects',
  changed: 'Your sign-in changed. Refresh to review projects for the current account.',
  failed,
  async read(response: Response): Promise<Snapshot | string> {
    if (!response.ok) return failed;
    const { projects } = await response.json();
    return Array.isArray(projects) ? { projects } : failed;
  },
};

export async function copyProjectIds(rows: readonly Pick<ProjectSummary, 'id'>[], current: () => boolean) {
  if (!current()) return reviewFailure(rows, source.changed);
  await navigator.clipboard.writeText(rows.map(row => row.id).join('\n'));
  if (!current()) return reviewFailure(rows, source.changed);
  return {keepSelection:true, message:'Copied '+rows.length+(rows.length === 1 ? ' project ID.' : ' project IDs.')};
}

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
  const { snapshot, term, toolbar } = useAssignmentReview<Snapshot>(source);
  const matches = snapshot?.projects.filter(p => [p.display_name,p.canonical_key,p.id,projectScope(p),...p.git_remotes]
    .some(value => value?.toLowerCase().includes(term)));

  return <section aria-label="Project definitions" className={panel+' space-y-3 p-3 text-sm'}>
    <AssignmentToolbar toolbar={toolbar} kind="projects" total={snapshot?.projects.length}
      placeholder="Find by project name, ID or remote" />
    {snapshot && matches && <BulkTable key={term} label="Project definitions" rows={matches} rowId={row=>row.id}
        storageKey="pcp_project_definitions_columns" rowLabel={row=>row.display_name} pageSize={12}
        operations={[{id:'copy',label:'Copy project IDs',run:selected => copyProjectIds(selected, snapshot.current)}]}
        className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]"
        columns={[
          {key:'name',header:'Project',min:160,className:'p-2'},
          {key:'checkouts',header:'Scope',min:104,className:'hidden p-2 sm:table-cell sm:w-1/4'},
          {key:'sessions',header:'Sessions',min:80,className:'hidden w-20 text-right md:table-cell lg:pr-4'},
          {key:'actions',header:'Actions',min:112,className:'w-20 p-2 text-right sm:w-28 lg:pr-4'},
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
