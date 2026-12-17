import { ArrowLeft, LockKeyhole, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import type { AssetDocument, AssetFolder, AssetTaskListing } from '@/lib/task-assets/contract';
import { button, panel, subtle } from './display';
import { FolderContents, TaskFolders } from './task-browser';
import { changed, TaskEditor, type Draft } from './task-editor';

const endpoint = '/api/v1/artifacts/tasks';
type Location = {task?: string; file?: string; q: string; page: number; attachmentPage: number};
type Data = AssetTaskListing | AssetFolder;
type Load = {location: Location; data?: Data; preview?: AssetDocument; error?: string};
const unavailable = 'This task or file is unavailable. Check your access and try again.';

class RequestError extends Error {
  constructor(public code = '', public lostAccess = false) { super(code); }
}

// Keep one identity for the lifetime of a draft. Never replay text with a
// replacement session's CSRF header, even if another tab just signed in.
async function request<T>(url: string, signal: AbortSignal, identity: string, body?: {content: string; name?: string; version?: number}): Promise<T> {
  const current = () => {
    const headers = uiAuthHeaders();
    if (!identity || headers.Authorization || headers['X-PCP-CSRF'] !== identity) throw new RequestError('',true);
    return headers;
  };
  const response = await fetch(url, {
    cache:'no-store', redirect:'error', credentials:'same-origin', signal,
    headers:{...current(), ...(body && {'Content-Type':'application/json'})},
    method:body ? body.version ? 'PATCH' : 'POST' : 'GET',
    body:body && JSON.stringify(body),
  });
  if ([401,403,404].includes(response.status)) throw new RequestError('',true);
  const payload = await response.json();
  current();
  if (!response.ok || !payload) throw new RequestError(payload?.code);
  return payload;
}

function initial(): Location {
  const params = new URLSearchParams(window.location.search);
  const task = params.get('task_id');
  const file = params.has('file_id') ? params.get('file_id')!.toLowerCase() : undefined;
  if (params.getAll('task_id').length > 1 || params.getAll('file_id').length > 1) {
    return {q:'', page:1, attachmentPage:1, file:''};
  }
  return {q:'',page:1,attachmentPage:1,task:task || undefined,file};
}

function taskUrl(id: string) {
  // No relative paths, including an encoded dot segment from a shared link.
  return /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,255}$/.test(id) ? endpoint + '/' + encodeURIComponent(id) : '';
}

export function TaskFiles({active, onDirty}: {active: boolean; onDirty: (dirty: boolean) => void}) {
  const [location,setLocation] = useState(initial);
  const [load,setLoad] = useState<Load>();
  const [draft,setDraft] = useState<Draft>();
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState<string>();
  const [conflict,setConflict] = useState(false);
  const [notice,setNotice] = useState('');
  const identity = useRef(uiAuthHeaders()['X-PCP-CSRF']);
  const pending = useRef<AbortController>();
  const content = useRef<HTMLDivElement>(null);
  const dirty = changed(draft);
  const path = location.task ? taskUrl(location.task) : endpoint;
  const current = load?.location === location && active ? load : undefined;
  const data = current?.data;
  const folder = data && 'task' in data ? data : undefined;
  const stale = draft?.saved && folder && folder.files.find(f=>f.id===draft.saved!.file.id)?.version !== draft.saved.file.version;

  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {event.preventDefault(); event.returnValue = true;};
    function navigate(event: MouseEvent) {
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download') || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.defaultPrevented || event.button !== 0) return;
      if (!window.confirm('Discard unsaved changes to this task file?')) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('beforeunload',warn);
    document.addEventListener('click',navigate,true);
    return () => {
      onDirty(false);
      window.removeEventListener('beforeunload',warn);
      document.removeEventListener('click',navigate,true);
    };
  },[dirty,onDirty]);

  useEffect(() => () => pending.current?.abort(),[]);
  useEffect(() => {
    setLoad(undefined);
    if (!active) return;
    const controller = new AbortController();
    let live = true;
    const timeout = window.setTimeout(() => controller.abort(),30000);
    async function loadPage() {
      const file = location.file;
      if (!path || (file !== undefined && (!location.task || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(file)))) {
        throw new RequestError('',true);
      }
      const query = location.task ? 'attachment_page='+location.attachmentPage
        : new URLSearchParams({q:location.q,page:String(location.page)}).toString();
      const result = await request<Data>(path+'?'+query,controller.signal,identity.current);
      if (!result.storage || (location.task
        ? !('task' in result) || result.task.id !== location.task || !Array.isArray(result.files)
        : !('tasks' in result) || !Array.isArray(result.tasks))) throw new RequestError('',true);
      let preview: AssetDocument | undefined;
      if (file) {
        if (!('task' in result) || !result.files.some(f => f.id === file)) throw new RequestError('', true);
        preview = await request<AssetDocument>(path+'/'+file, controller.signal, identity.current);
        if (preview.file?.id !== file || typeof preview.content !== 'string') throw new RequestError('', true);
      }
      if (live) setLoad({location,data:result,preview});
    }
    void loadPage().catch(reason => {
      if (!live) return;
      if (reason instanceof RequestError && reason.lostAccess) {
        setDraft(undefined);
        setNotice('');
        refreshComponentSettings();
      }
      setLoad({location,error:unavailable});
    }).finally(() => window.clearTimeout(timeout));
    return () => { live = false; controller.abort(); window.clearTimeout(timeout); };
  },[location,path,active]);

  function discard() {
    return !dirty || window.confirm('Discard unsaved changes to this task file?');
  }
  function navigate(next: Location, message = '') {
    setNotice(message);
    setError(undefined);
    setConflict(false);
    setDraft(undefined);
    setLocation(next);
    const query = next.task ? '?task_id='+encodeURIComponent(next.task) + (next.file ? '&file_id='+encodeURIComponent(next.file) : '') : '';
    window.history.replaceState(window.history.state,'','/artifacts'+query);
    content.current?.focus({preventScroll:true});
    content.current?.scrollIntoView({block:'nearest'});
  }

  async function edit(id?: string, write = false) {
    if (pending.current || !folder || !active || document.hidden || !path) return;
    setError(undefined);
    setNotice('');
    if (!id && !write) {
      setConflict(false);
      setDraft({name:'',content:''});
      requestAnimationFrame(() => document.getElementById('asset-name')?.focus());
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const timeout = window.setTimeout(() => controller.abort(),30000);
    setSaving(true);
    try {
      const body = write && draft ? (draft.saved
        ? {version:draft.saved.file.version,content:draft.content} : {name:draft.name,content:draft.content}) : undefined;
      const url = path + (id ? '/'+encodeURIComponent(id) : '');
      const doc = await request<AssetDocument>(url,controller.signal,identity.current,body);
      if (!doc.file?.id || (id && doc.file.id !== id) || typeof doc.content !== 'string') throw new RequestError();
      if (write) {
        navigate({...location}, 'Saved ' + doc.file.name + ' · Version ' + doc.file.version);
      } else {
        // Another tab can save after listing or before a conflict reload.
        // Recheck the folder (including quotas) before enabling another edit.
        // A newer change during that refresh must still surface as a conflict.
        if (folder.files.find(file => file.id === doc.file.id)?.version !== doc.file.version) {
          setLocation(selected => selected === location ? {...selected} : selected);
        }
        setConflict(false);
        setDraft({saved:doc,content:doc.content,name:doc.file.name});
        requestAnimationFrame(() => document.getElementById('asset-text')?.focus());
      }
    } catch (reason) {
      if (reason instanceof RequestError && reason.lostAccess) {
        setDraft(undefined);
        setLoad({location,error:unavailable});
        refreshComponentSettings();
      } else if (reason instanceof RequestError && reason.code === 'VERSION_CONFLICT') setConflict(true);
      else {
        const messages: Record<string,string> = {
          NAME_CONFLICT:'This filename is already in use. Choose another name.',
          INVALID_ASSET:'Check the name and remove any non-text characters.',
          FILE_TOO_LARGE:'Use at most 64 KiB of UTF-8 text.',
          TASK_QUOTA:'This task has reached its storage limit.',
          STORAGE_UNAVAILABLE:'Task storage is unavailable. Check the mount and try again.',
        };
        setError((reason instanceof RequestError && messages[reason.code]) ||
          (write ? 'Save could not be confirmed. Check the saved version before retrying.' : 'Unable to read the saved file.'));
      }
    } finally {
      window.clearTimeout(timeout);
      pending.current = undefined;
      setSaving(false);
    }
  }

  return <section aria-label="Private task files" className="min-w-0 space-y-4">
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><LockKeyhole size={17} aria-hidden />Private task files</h2>
        <p className={'max-w-2xl text-sm ' + subtle}>Keep project files in Git and sync them to your remote. Save only short, task-specific text here.</p>
      </div>
      {!draft && <button type="button" className={button} disabled={!current || saving}
        onClick={() => navigate({...location})}><RefreshCw size={15} aria-hidden />Refresh task files</button>}
    </header>
    {location.task && <div className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={saving} className={button} onClick={() => {
        if (discard()) navigate({...location,task:undefined,file:undefined,attachmentPage:1});
      }}><ArrowLeft size={15} aria-hidden />All tasks</button>
      {folder && <h2 className="min-w-0 break-words text-lg font-semibold [overflow-wrap:anywhere]">{folder.task.title}</h2>}
    </div>}
    <div ref={content} tabIndex={-1} className="min-w-0 scroll-mt-20 space-y-4 rounded-lg outline-offset-2">
      {!current ? <p className={panel+' p-5 text-sm'} role="status">Loading task files…</p>
        : !data ? <div className={panel+' space-y-3 p-5 text-sm'}>
          <p role="alert">{current.error}</p>
          <button type="button" className={button} onClick={() => setLocation({...location})}>Retry</button>
        </div> : <>
          {notice && <p role="status" className="break-all text-sm text-emerald-700 dark:text-emerald-300">{notice}</p>}
          {!data.storage.mounted && <p role="alert" className="text-sm text-amber-800 dark:text-amber-200">
            Task storage is unavailable. Message attachments remain read-only. Ask an administrator to verify the private storage mount.
          </p>}
          {!draft && error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
          {saving && !draft && <p role="status">Opening file…</p>}
          {current.preview ? <article aria-label="Task file preview" className={panel+' space-y-3 p-4 [overflow-wrap:anywhere]'}>
            <button type="button" className={button} onClick={() => navigate({...location,file:undefined})}>
              <ArrowLeft size={15} aria-hidden />Open task folder
            </button>
            <h3 className="font-semibold">{current.preview.file.name}</h3>
            <p className={'text-sm ' + subtle}>Version {current.preview.file.version} · Read only</p>
            <pre className="whitespace-pre-wrap text-sm leading-6">{current.preview.content}</pre>
          </article> : folder ? draft ?
            <TaskEditor draft={draft} folder={folder} saving={saving} error={error} conflict={!!stale || conflict}
              edit={next => {setDraft(next); setError(undefined); if (!next.saved) setConflict(false);}}
              close={() => {if (discard()) navigate({...location});}}
              reload={() => {if (discard()) void edit(draft.saved?.file.id);}}
              save={() => void edit(draft.saved?.file.id,true)} />
            : <FolderContents folder={folder} path={path} open={id => void edit(id)}
                page={attachmentPage => navigate({...location,attachmentPage})} />
          : 'tasks' in data && <TaskFolders data={data} q={location.q}
              search={(q,page) => navigate({...location,q,page})}
              open={task => navigate({...location,task,attachmentPage:1})} />}
        </>}
    </div>
  </section>;
}
