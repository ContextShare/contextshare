import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ArtifactListing, AttachmentFile } from '@/lib/artifacts';
import { uiAuthHeaders } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { button, bytes, panel, subtle } from './display';
import { Files, Folders, type Filter } from './files';
import { lazyComponent } from '@cdk/lazy';

const Preview = lazyComponent('attachment preview', () => import('./preview').then(m => m.Preview));

const initial: Filter = {folder: null, q: '', order: 'recent', page: 1, folder_page: 1, refresh: 0};

function useListing(filter: Filter) {
  const router = useRouter();
  const [state, setState] = useState<{filter: Filter; data: ArtifactListing | null}>();
  useEffect(() => {
    const headers = uiAuthHeaders();
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30000);
    const params = new URLSearchParams({
      page: String(filter.page), folder_page: String(filter.folder_page), order: filter.order,
    });
    if (filter.folder) params.set('session', filter.folder);
    if (filter.q) params.set('q', filter.q);
    async function load() {
      const response = await fetch('/api/v1/artifacts?' + params, {
        headers, signal: controller.signal, cache: 'no-store', redirect: 'error',
      });
      if (!active) return;
      if (response.status === 401) { refreshComponentSettings(); router.replace('/login?next=/artifacts'); return; }
      if (response.status === 403) refreshComponentSettings();
      if (!response.ok) throw new Error();
      const data: ArtifactListing = await response.json();
      if (!data.storage || !Array.isArray(data.files) || !Array.isArray(data.folders)) throw new Error();
      if (filter.folder && (data.selected_folder && data.selected_folder.id !== filter.folder ||
          data.files.some(file => file.session_id !== data.selected_folder?.id))) throw new Error();
      if (!active) return;
      const next = uiAuthHeaders();
      if (headers.Authorization !== next.Authorization || headers['X-PCP-CSRF'] !== next['X-PCP-CSRF']) {
        refreshComponentSettings();
        return;
      }
      setState({filter, data});
    }
    void load().catch(() => { if (active) setState({filter, data: null}); }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [filter, router]);
  return state?.filter === filter ? state.data : undefined;
}

export function Attachments() {
  const [filter, setFilter] = useState(initial);
  const [chosen, setChosen] = useState<string>();
  const details = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const data = useListing(filter);
  const file = data?.files.find(row => row.id === chosen);
  function change(patch: Partial<Filter>) {
    setChosen(undefined);
    setFilter(old => ({...old, ...patch}));
    grid.current?.scrollIntoView({block: 'nearest'});
  }
  function open(row: AttachmentFile) {
    trigger.current = document.activeElement as HTMLElement;
    setChosen(row.id);
    requestAnimationFrame(() => {
      details.current?.focus({preventScroll: true});
      details.current?.scrollIntoView({block: 'nearest'});
    });
  }
  function close() {
    setChosen(undefined);
    trigger.current?.focus();
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">Session attachments
        <span className={'rounded-full bg-slate-100 px-2 py-1 text-xs font-normal dark:bg-slate-800 ' + subtle}>Read-only</span>
      </h2>
      <button type="button" className={button} disabled={data === undefined}
        onClick={() => change({refresh: filter.refresh+1})}><RefreshCw size={15} aria-hidden />Refresh files</button>
    </div>
    {data === undefined ? <p role="status" className={panel + ' p-6 text-sm'}>Loading attachments…</p>
      : !data ? <p role="alert" className={panel + ' p-6 text-sm'}>Unable to list attachments. Check your access and refresh files.</p>
      : <>
        <p className={'text-sm ' + subtle}>{data.references.toLocaleString()} attachments · {bytes(data.bytes)} across {data.sessions.toLocaleString()} {data.sessions === 1 ? 'session' : 'sessions'}</p>
        <div ref={grid} className={'grid min-w-0 items-start gap-4 lg:grid-cols-[14rem_minmax(0,1fr)] ' +
          (file ? 'xl:grid-cols-[14rem_minmax(0,1fr)_21rem]' : '')}>
          <Folders data={data} filter={filter} change={change} />
          <Files data={data} filter={filter} change={change} open={open} current={file?.id} />
          {file && <div className="min-w-0 scroll-mt-20 rounded-xl outline-offset-2 lg:col-start-2 xl:col-start-3 xl:sticky xl:top-20"
            ref={details} tabIndex={-1} onKeyDown={e => { if (e.key === 'Escape') close(); }}>
            <Preview key={file.id} file={file} close={close} />
          </div>}
        </div>
      </>}
  </div>;
}
