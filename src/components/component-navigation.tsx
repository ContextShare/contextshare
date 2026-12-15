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
const approval = { id: 'contextapproval', label: 'Approvals', icon: ListChecks, href: '/approvals', personal: true,
  description: 'Review questions from waiting agents' };
const components: readonly ComponentEntry[] = [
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

// A waiting agent's questions should be one click away even on a phone.
export function ApprovalShortcut({ pathname }: { pathname: string }) {
  const current = isCurrent(approval, pathname);
  const Icon = approval.icon;
  return (
    <Link href={approval.href} title={approval.description} aria-current={current ? 'page' : undefined}
      className={`inline-flex h-10 w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md border text-[10px] font-semibold leading-3 focus-visible:ring-2 focus-visible:ring-sky-500 sm:w-auto sm:flex-row sm:gap-1.5 sm:px-2.5 sm:text-sm ${
        current ? 'border-sky-700 bg-sky-700 text-white' :
          'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200 dark:hover:bg-sky-900'
      }`}>
      <Icon size={17} aria-hidden />
      <span>{approval.label}</span>
    </Link>
  );
}

export function ComponentNavigation({ pathname, personal }: { pathname: string; personal: boolean }) {
  const entries = personal ? components : [approval, ...components];
  return (
    <ul className="space-y-0.5">
      {entries.map(entry => {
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
