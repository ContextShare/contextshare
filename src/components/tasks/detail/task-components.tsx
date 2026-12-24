'use client';

import { useEffect, useState } from 'react';
import { lazyComponent, Widget } from '@cdk/lazy';
import { ExternalLink } from 'lucide-react';
import { useComponentSettings } from '@/lib/use-component-settings';

const TaskRules = lazyComponent('rules', () => import('@features/rules/widget').then(m => m.TaskRules));
const TaskApprovalHistory = lazyComponent('approval history', () => import('@features/approval/widgets').then(m => m.TaskApprovalHistory));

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
    {enabled.has('contextrules') && <Widget title="Inherited rules"><TaskRules taskId={taskId}/></Widget>}
    {enabled.has('contextsearch') && <a target="_blank" rel="noopener noreferrer" title="Opens in a new tab"
      className="flex min-h-11 items-center gap-2 px-3 text-sm text-primary-700 hover:underline dark:text-primary-300"
      href={'/settings?task_id=' + encodeURIComponent(taskId) + '#diagnostics'}>
      Check task index in Settings <ExternalLink size={14} aria-hidden />
    </a>}
  </section>;
}
