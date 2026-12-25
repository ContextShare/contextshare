'use client';

import { useState } from 'react';
import { FolderGit2, FolderInput, ListTodo } from 'lucide-react';
import { quiet } from '@cdk/styles';
import type { SignedInUser } from '@/lib/client-auth';
import { ProjectAssignments } from './project-assignments';
import { ProjectDefinitions } from './project-definitions';
import { UnassignedTasks } from './unassigned-tasks';

const sections = [
  {label:'Project definitions', icon:FolderGit2},
  {label:'Unassigned tasks', icon:ListTodo},
  {label:'Unassigned sessions', icon:FolderInput},
] as const;

/** Changing sections always loads a new review, including any newly inferred projects. */
export function ProjectSettings({user}: {user: SignedInUser}) {
  const readOnly = user.method === 'recovery';
  const [selected, select] = useState<typeof sections[number]['label']>('Unassigned tasks');
  return <section aria-labelledby="project-settings-heading" className="space-y-4">
    <h1 id="project-settings-heading" className="text-xl font-semibold">Projects</h1>
    {readOnly && <p className={quiet}>Sign in with your identity provider to change project settings.</p>}
    <div role="group" aria-label="Project settings" className="flex flex-wrap gap-1">
      {sections.map(({label, icon:Icon}) => <button type="button" key={label} aria-pressed={selected === label}
        onClick={() => select(label)}
        className={'inline-flex min-h-10 items-center gap-2 rounded-lg px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-sky-500 ' +
          (selected === label ? 'bg-sky-100 font-semibold text-sky-900 dark:bg-sky-950 dark:text-sky-100' :
            'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800')}>
        <Icon size={16} aria-hidden /> {label}
      </button>)}
    </div>
    {selected === 'Project definitions' && <ProjectDefinitions user={user} />}
    {selected === 'Unassigned tasks' && <UnassignedTasks readOnly={readOnly} />}
    {selected === 'Unassigned sessions' && <ProjectAssignments readOnly={readOnly} />}
  </section>;
}
