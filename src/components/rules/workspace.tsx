'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Folders, ListTree } from 'lucide-react';
import { breakGlassToken, csrfCookie } from '@/lib/client-auth';
import { refreshComponentSettings } from '@/lib/use-component-settings';
import { RuleLibrary } from './library';
import { Help } from './help';
import { TaskRules } from './tasks';
import { Access, libraryPath, useRules } from './use-rules';
import type { RuleHistory } from '@/lib/rules/library-contract';
import { button, muted, panel, primary } from './styles';

function message(code: string) {
  if (code === 'RULE_CHANGED' || code === 'RULE_SCOPE_CHANGED') {
    return 'The rule or its scope changed. Reload to review the current version before making changes.';
  }
  if (code === 'UNCERTAIN') return 'The server did not confirm the change. Reload and check the latest revision before trying again.';
  if (code === 'IDENTITY') return 'Your sign-in changed. Reload to check access again.';
  if (code === 'TOO_MANY_RULES') return 'Too many rules are in scope to assemble a complete prompt.';
  return 'Your access to these rules or tasks has changed. Reload to check what is available.';
}

function RulePreview({project, rule, task}: {project: string; rule: string; task: string | null}) {
  const query = new URLSearchParams({project_id: project, rule_id: rule});
  if (task) query.set('task_id', task);
  const {state} = useRules<RuleHistory>(libraryPath + '?' + query);
  if (state.status === 'loading') return <p role="status">Opening rule…</p>;
  const revision = state.status === 'ready' ? state.data.revisions[0] : null;
  if (!revision || revision.id !== rule || revision.taskId !== task || revision.state === 'retired') {
    return <p role="alert">This rule is unavailable.</p>;
  }
  return <article aria-label="Rule preview" className={panel + ' space-y-3 p-4 [overflow-wrap:anywhere]'}>
    <h2 className="text-lg font-semibold">{revision.title}</h2>
    <p className={muted}>Revision {revision.revision} · {revision.state} · Read only</p>
    {revision.source && <p className={muted}>{revision.source.repository} · {revision.source.path}</p>}
    {!!revision.paths.length && <p className={muted}>{revision.paths.join(' · ')}</p>}
    <pre className="whitespace-pre-wrap text-sm leading-6">{revision.text}</pre>
  </article>;
}

function Workspace() {
  const router = useRouter();
  const params = useSearchParams();
  const task = params.get('task_id');
  const [tree, setTree] = useState(task !== null);
  const [identity, setIdentity] = useState<{current: () => boolean}>();
  const [failure, setFailure] = useState<string | null>(null);

  const block = useCallback((code: string) => {
    setIdentity(undefined);
    setFailure(code);
    if (code === 'LOGIN') router.replace('/login?next=/rules');
    refreshComponentSettings();
  }, [router]);

  useEffect(() => setTree(task !== null), [task]);
  useEffect(() => {
    const hide = () => setIdentity(undefined);
    function check() {
      if (document.hidden) return hide();
      if (identity) {
        if (!identity.current()) block('IDENTITY');
        return;
      }
      const login = csrfCookie();
      if (!login || breakGlassToken()) return block('IDENTITY');
      setIdentity({current: () => !breakGlassToken() && csrfCookie() === login});
    }
    if (failure !== null) return;
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', check);
    window.addEventListener('focus', check);
    window.addEventListener('storage', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('storage', check);
    };
  }, [failure, identity, block]);

  const access = useMemo(() => identity ? {current: identity.current, block} : null, [identity, block]);
  if (failure !== null) return <div role="alert" className={panel + ' space-y-3 p-4'}>
    <p className={muted}>{message(failure)}</p>
    <button type="button" className={button} onClick={() => setFailure(null)}>Reload rules</button>
  </div>;
  if (!access) return <p role="status" className={muted}>Checking access…</p>;
  if (params.has('rule_id')) {
    const project = params.get('project_id');
    const rule = params.get('rule_id');
    const key = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,255}$/;
    const unique = ['project_id', 'rule_id', 'task_id'].every(name => params.getAll(name).length <= 1);
    return <Access.Provider value={access}>
      <button className={button + ' mb-4'} onClick={() => router.push('/rules')}>Open project library</button>
      {unique && project && key.test(project) && (task === null || key.test(task)) &&
        rule && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(rule)
        ? <RulePreview project={project} rule={rule.toLowerCase()} task={task} />
        : <p role="alert">This rule is unavailable.</p>}
    </Access.Provider>;
  }
  return <Access.Provider value={access}>
    <div role="group" aria-label="Rules view" className="mb-4 flex flex-wrap items-center gap-2">
      <button type="button" className={tree ? button : primary} aria-pressed={!tree} onClick={() => setTree(false)}
        title="Preview project rules without task briefs">
        <Folders size={16} aria-hidden />Project library
      </button>
      <button type="button" className={tree ? primary : button} aria-pressed={tree} onClick={() => setTree(true)}
        title="Read the complete prompt for a task and inspect inherited instructions">
        <ListTree size={16} aria-hidden />Task prompts
      </button>
      <Help name="About Rules views">
        <p><strong>Project library</strong> shows repository rules and project additions, even before you create a task.</p>
        <p><strong>Task prompts</strong> shows a task’s available briefs from parent to child, plus matching project and task rules.</p>
      </Help>
    </div>
    {tree ? <TaskRules key={task ?? ''} /> : <RuleLibrary />}
  </Access.Provider>;
}

export function RulesWorkspace() {
  return <Suspense fallback={<p role="status" className={muted}>Loading rules…</p>}>
    <Workspace />
  </Suspense>;
}
