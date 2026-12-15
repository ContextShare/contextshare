import Link from 'next/link';
import { ChartColumn, ListChecks, ListFilter, Paperclip, Search, type LucideIcon } from 'lucide-react';

type ComponentEntry = {
  id: string;
  label: string;
  icon: LucideIcon;
  description: string;
  href?: string;
  personal?: boolean;
};

// Keep the catalog in docs/components/index.md in sync with this registration.
// Only register real destinations. Attachments live in the session viewer.
const components: readonly ComponentEntry[] = [
  { id: 'contextapproval', label: 'Approvals', icon: ListChecks, href: '/approvals', personal: true,
    description: 'Review questions from waiting agents' },
  { id: 'contextstats', label: 'Stats', icon: ChartColumn, href: '/profile', personal: true,
    description: 'See your task and session totals' },
  { id: 'contextsearch', label: 'Search', icon: Search, href: '/search',
    description: 'Search with filters and scopes' },
  { id: 'contextartifacts', label: 'Artifacts', icon: Paperclip, href: '/dashboard',
    description: 'Open a session to view its attachments' },
  { id: 'contextrules', label: 'Conditional Rules', icon: ListFilter,
    description: 'Project and shared instructions' },
];

// Sessions remains the primary destination for the dashboard.
function isCurrent(entry: ComponentEntry, pathname: string) {
  return entry.href === pathname && entry.href !== '/dashboard';
}

export function componentIsActive(pathname: string, personal: boolean) {
  return components.some(entry => (!entry.personal || personal) && isCurrent(entry, pathname));
}

export function ComponentNavigation({ pathname, personal }: { pathname: string; personal: boolean }) {
  return (
    <ul className="space-y-0.5">
      {components.map(entry => {
        const { id, label, icon: Icon, description, href } = entry;
        const current = isCurrent(entry, pathname);
        const status = !href ? 'Planned' : entry.personal && !personal ? 'Sign in with Casdoor' : null;
        const details = <>
          <Icon size={17} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2 font-medium">
              <span>{label}</span>
              {status && <span className="text-xs font-normal">{status}</span>}
            </span>
            <span id={id + '-hint'} className="block text-xs text-slate-500 dark:text-slate-400">{description}</span>
          </span>
        </>;
        return (
          <li key={id}>
            {href && !status
              ? <Link href={href} aria-label={label} aria-describedby={id + '-hint'} aria-current={current ? 'page' : undefined}
                  className={`flex items-start gap-3 rounded-md px-3 py-2 text-sm hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 dark:hover:bg-slate-800 ${
                    current ? 'bg-sky-50 text-sky-900 dark:bg-sky-950/50 dark:text-sky-100' : 'text-slate-700 dark:text-slate-200'
                  }`}>{details}</Link>
              : <div className="flex items-start gap-3 rounded-md px-3 py-2 text-sm text-slate-500 dark:text-slate-400">{details}</div>}
          </li>
        );
      })}
    </ul>
  );
}
