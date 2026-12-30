'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { FolderOpen, Pencil, Plus, ScrollText, Trash2 } from 'lucide-react';
import { button, control, panel, primary, quiet } from '@cdk/styles';
import { ContextHelp } from '@/components/context-help';
import { uiAuthHeaders, type SignedInUser } from '@/lib/client-auth';
import { DEVICE_KINDS, deviceKindFromId, MAX_DEFINITION_REMOTES } from '@/lib/project-identity';
import { useComponentEnabled } from '@/lib/use-component-settings';
import { approvalFolderLink } from '@/lib/artifact-preview';
import { KIND_LABEL, projectRulesHref, type ProjectDetail, type Workspace } from './types';
import { projectScope } from './assignment-options';

type Props = {
  detail: ProjectDetail;
  user: SignedInUser;
  reload: () => Promise<boolean>;
};

type Checkout = Omit<Workspace,'last_seen_at'>;
const field = control + ' mt-1 block w-full font-normal';
const remove = button + ' text-red-700 dark:text-red-300';

function formatIssue(issue: {path?: (number|string)[]; message?: string}) {
  const [field,index,property] = issue.path ?? [];
  const part = field === 'workspaces' ? 'Directory' : field === 'git_remotes' ? 'Remote' : String(field ?? 'Project');
  const label = [part, typeof index === 'number' ? index+1 : '', property].filter(Boolean).join(' ').replaceAll('_',' ');
  return label + ' — ' + (issue.message || 'Check this value.');
}

export function DefinitionEditor({ detail, user, reload }: Props) {
  const {project,revision} = detail;
  const rules = useComponentEnabled('contextrules');
  const artifacts = useComponentEnabled('contextartifacts');
  const approval = useComponentEnabled('contextapproval');
  const prompt = rules && projectRulesHref(project, user);
  const [editing, edit] = useState(false);
  const [saved, setSaved] = useState(false);
  const section = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const reveal = () => {
      if (window.location.hash !== '#definition') return;
      edit(true);
      section.current?.scrollIntoView({block:'start'});
    };
    reveal();
    window.addEventListener('hashchange',reveal);
    return () => window.removeEventListener('hashchange',reveal);
  },[]);

  function close(success: boolean) {
    edit(false);
    setSaved(success);
    if (location.hash === '#definition') history.replaceState(history.state,'',location.pathname + location.search);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  if (!project.editable || !revision || user.method === 'recovery') return null;
  return <section id="definition" ref={section} className="scroll-mt-20 space-y-3 text-sm" aria-label="Project definition">
    <div className="flex flex-wrap items-center gap-2">
      {!editing && <button className={primary} type="button" ref={trigger} onClick={() => { edit(true); setSaved(false); }}>
        <Pencil aria-hidden size={16} /> Edit project
      </button>}
      {prompt && <Link className={button} href={prompt} prefetch={false}
        {...(editing && {target:'_blank',rel:'noopener noreferrer'})}>
        <ScrollText aria-hidden size={16} /> Task rules
      </Link>}
      {approval && artifacts && !project.archived && project.owner_user_id === user.user_id &&
        <Link className={button} href={approvalFolderLink({project:project.id})} prefetch={false}
          {...(editing && {target:'_blank',rel:'noopener noreferrer'})}>
          <FolderOpen aria-hidden size={16} /> Approval previews
        </Link>}
      {saved && <span role="status" className="text-emerald-700 dark:text-emerald-300">Project saved.</span>}
    </div>
    {editing && <DefinitionForm detail={detail} reload={reload} close={close} />}
  </section>;
}

function DefinitionForm({detail, reload, close}: Omit<Props,'user'> & {close:(saved:boolean) => void}) {
  const {project,instances=[]} = detail;
  // Pin the reviewed snapshot even if the surrounding session list refreshes.
  const [revision] = useState(detail.revision);
  const [auth] = useState(uiAuthHeaders);
  const [name, setName] = useState(project.display_name);
  const [description, describe] = useState(project.description ?? '');
  const [remotes, setRemotes] = useState(() => project.git_remotes.map((value,i) => ({id:i,value})));
  const [workspaces, setWorkspaces] = useState<Checkout[]>(detail.workspaces);
  const next = useRef(remotes.length);
  const deviceOptions = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);

  function change(id: string, patch: Partial<Checkout>) {
    setWorkspaces(rows => rows.map(ws => ws.id === id ? {...ws,...patch} : ws));
  }

  function setInstance(ws: Checkout, device_id: string) {
    const known = workspaces.find(row => row.id !== ws.id && row.device_id === device_id);
    const instance = instances.find(i => i.device_id === device_id);
    change(ws.id, {device_id, ...(known || instance ? {
      device_kind: known?.device_kind ?? deviceKindFromId(device_id),
      device_label: known?.device_label ?? instance?.label ?? null,
    } : {})});
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || stale) return;
    setBusy(true);
    setError('');
    const unchanged = () => {
      const current = uiAuthHeaders();
      return current.Authorization === auth.Authorization && current['X-PCP-CSRF'] === auth['X-PCP-CSRF'];
    };
    try {
      if (!unchanged()) { setError('Your sign-in changed. Reload this page before editing.'); return; }
      const response = await fetch('/api/v1/projects/'+encodeURIComponent(project.id), {
        method:'PUT', cache:'no-store', redirect:'error', headers:{...auth,'Content-Type':'application/json'},
        body:JSON.stringify({
          revision, display_name:name, description:description.trim() || null,
          git_remotes:remotes.map(r => r.value.trim()),
          workspaces:workspaces.map(ws => ({
            device_id:ws.device_id.trim(), device_label:ws.device_label?.trim() || null,
            device_kind:ws.device_kind, directory:ws.directory.trim(), default_branch:ws.default_branch?.trim() || null,
          })),
        }),
      });
      const result = await response.json();
      if (!unchanged()) { setError('Your sign-in changed. Reload this page to verify the saved definition.'); return; }
      if (!response.ok || !result.success) {
        setStale(response.status === 409);
        setError(result.details?.length ? result.details.map(formatIssue).join(' · ') :
          result.error || 'Could not save the project. Check your entries and try again.');
        return;
      }
      if (await reload()) close(true);
      else { setStale(true); setError('Project saved. Reload to see the latest definition.'); }
    } catch {
      setError('Could not verify the save. Check your connection and try again.');
    } finally { setBusy(false); }
  }

  return <form className={panel+' p-4'} onSubmit={save} aria-label="Edit project">
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      <legend className="mb-2 text-base font-semibold">Project definition</legend>
      <label className="block font-medium">Project name
        <input className={field} required maxLength={200} value={name} onChange={e=>setName(e.target.value)} />
      </label>
      <label className="block font-medium">Description
        <textarea className={field+' py-2'} rows={2} maxLength={4000} value={description} onChange={e=>describe(e.target.value)} />
      </label>
      {project.maintenance_device_id ? <p className={quiet}>
        {projectScope(project)}. The device and drive scope are fixed. This setting grants no filesystem access.
      </p> : <>
      <fieldset className="min-w-0 space-y-2">
        <legend className="font-semibold">Git remotes <ContextHelp label="Git remotes"
          help="Add repository URLs or SSH paths. The first remote supplies the clone command." /></legend>
        {remotes.map(({id,value},i) => <div key={id} className="flex gap-2">
          <input className={control+' flex-1 font-mono'} required value={value} maxLength={500}
            aria-label={'Git remote '+(i+1)} placeholder="github.com/owner/repository" spellCheck={false}
            onChange={e => setRemotes(remotes.map(r => r.id === id ? {id,value:e.target.value} : r))} />
          <button type="button" className={remove} aria-label={'Remove Git remote '+(i+1)}
            onClick={()=>setRemotes(remotes.filter(r => r.id !== id))}><Trash2 aria-hidden size={16}/></button>
        </div>)}
        <button className={button} type="button" disabled={remotes.length >= MAX_DEFINITION_REMOTES}
          onClick={()=>setRemotes([...remotes,{id:next.current++,value:''}])}>
          <Plus aria-hidden size={16} /> Add remote
        </button>
      </fieldset>
      <fieldset className="min-w-0 space-y-3">
        <legend className="font-semibold">Allowed working directories <ContextHelp label="Allowed working directories"
          help="Choose an instance or enter its device ID. More than one project can use the same directory." /></legend>
        <p className={quiet}>These paths and their subdirectories help match sessions and grant no filesystem access.</p>
        <datalist id={deviceOptions}>
          {instances.map(instance => <option key={instance.device_id} value={instance.device_id}>{instance.label}</option>)}
        </datalist>
        {workspaces.map((ws,i) => <fieldset key={ws.id} className={panel+' p-3'}>
          <legend className={quiet+' px-1'}>Directory {i+1}</legend>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="min-w-0">Instance ID
              <input className={field} value={ws.device_id} list={deviceOptions} required maxLength={80} spellCheck={false}
                onChange={e=>setInstance(ws,e.target.value)} placeholder="win-laptop" />
            </label>
            <label className="min-w-0">Instance type
              <select className={field} value={ws.device_kind} onChange={e=>change(ws.id,{device_kind:e.target.value})}>
                {DEVICE_KINDS.map(kind => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
              </select>
            </label>
            <label className="min-w-0">Label (optional)
              <input className={field} maxLength={100} value={ws.device_label ?? ''} onChange={e=>change(ws.id,{device_label:e.target.value})} />
            </label>
            <label className="min-w-0 sm:col-span-2">Absolute working directory
              <input className={field+' font-mono'} required maxLength={1024} value={ws.directory} spellCheck={false}
                placeholder={ws.device_kind==='windows' ? 'D:/work/repository' : '/home/user/repository'}
                onChange={e=>change(ws.id,{directory:e.target.value})} />
            </label>
            <label className="min-w-0">Default branch (optional)
              <input className={field} maxLength={200} value={ws.default_branch ?? ''} placeholder="main" spellCheck={false}
                onChange={e=>change(ws.id,{default_branch:e.target.value})} />
            </label>
          </div>
          <button className={remove+' mt-3'} type="button" aria-label={'Remove directory '+(i+1)}
            onClick={()=>setWorkspaces(workspaces.filter(row=>row.id !== ws.id))}>
            <Trash2 aria-hidden size={16}/> Remove directory
          </button>
        </fieldset>)}
        <button type="button" className={button} disabled={workspaces.length>=200} onClick={()=>setWorkspaces([...workspaces,{
          id:'new-'+next.current++, device_id:'', device_kind:'linux-remote', device_label:null, directory:'', default_branch:null,
        }])}><Plus aria-hidden size={16}/> Add directory</button>
      </fieldset>
      <p className={quiet}>When you change a list, plugins can only refresh entries you keep in that list. Existing sessions stay assigned.</p>
      </>}
      {error && <div className="space-y-2 text-red-700 dark:text-red-300" role="alert">
        <p>{error}</p>
        {stale && <button className={button} type="button" onClick={()=>window.location.reload()}>Discard draft and reload</button>}
      </div>}
      <div className="flex flex-wrap gap-2">
        <button className={primary} type="submit" disabled={stale}>{busy ? 'Saving…' : 'Save project'}</button>
        <button className={button} type="button" onClick={()=>close(false)}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}
