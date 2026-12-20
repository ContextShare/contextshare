'use client';

import { useEffect, useState } from 'react';
import { lazyComponent, Widget } from '@cdk/lazy';
import { useComponentSettings } from '@/lib/use-component-settings';

const TaskRules = lazyComponent('rules', () => import('./task-rules').then(m => m.TaskRules));
const TaskIndex = lazyComponent('search index', () => import('./task-index').then(m => m.TaskIndex));
const TaskApprovalHistory = lazyComponent('approval history', () => import('./task-approval-history').then(m => m.TaskApprovalHistory));

export function TaskComponents({taskId}:{taskId:string}) {
  const settings = useComponentSettings();
  const [visible,setVisible] = useState(true);
  useEffect(()=>{
    const update=()=>setVisible(!document.hidden);
    update();
    document.addEventListener('visibilitychange',update);
    return ()=>document.removeEventListener('visibilitychange',update);
  },[]);
  if (!visible || !settings?.editable) return null;
  const enabled = new Set(settings.components.filter(c=>c.enabled).map(c=>c.id));
  if (!enabled.has('contextapproval') && !enabled.has('contextsearch') && !enabled.has('contextrules')) return null;
  return <section aria-label="Task components" className="min-w-0 divide-y rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
    {enabled.has('contextapproval') && <Widget title="Approval history"><TaskApprovalHistory taskId={taskId}/></Widget>}
    {enabled.has('contextsearch') && <Widget title="Search index"><TaskIndex taskId={taskId}/></Widget>}
    {enabled.has('contextrules') && <Widget title="Inherited rules"><TaskRules taskId={taskId}/></Widget>}
  </section>;
}
