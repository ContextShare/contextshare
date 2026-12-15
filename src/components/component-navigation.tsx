import Link from 'next/link';
import type { ComponentId } from '@/lib/component-contract';
import { useComponentSettingsState } from '@/lib/use-component-settings';
import { ChartColumn, ListChecks, ListFilter, Paperclip, Search, type LucideIcon } from 'lucide-react';

type ComponentEntry = {
  id: ComponentId;
  label: string;
  icon: LucideIcon;
  description: string;
  href: string;
  personal?: boolean;
};

// Keep the catalog in docs/components/index.md in sync with this registration.
// Only register real destinations. Attachments live in the session viewer.
const components: readonly ComponentEntry[] = [
  { id: 'contextapproval', label: 'Approvals', icon: ListChecks, href: '/approvals', personal: true,
    description: 'Review questions from waiting agents' },
  { id: 'contextstats', label: 'Stats', icon: ChartColumn, href: '/profile', personal: true,
    description: 'See totals and explore a session’s timing and tokens' },
  { id: 'contextsearch', label: 'Search', icon: Search, href: '/search',
    description: 'Search with filters and scopes' },
  { id: 'contextartifacts', label: 'Artifacts', icon: Paperclip, href: '/dashboard',
    description: 'Open a session to view its attachments' },
  { id: 'contextrules', label: 'Conditional Rules', icon: ListFilter, href: '/rules',
    description: 'Preview shared and project instructions' },
];

// Sessions remains the primary destination for the dashboard.
function isCurrent(entry: ComponentEntry, pathname: string) {
  return entry.href !== '/dashboard' && (pathname === entry.href || pathname.startsWith(entry.href + '/'));
}

export function componentIsActive(pathname: string, personal: boolean) {
  return components.some(entry => (!entry.personal || personal) && isCurrent(entry, pathname));
}

export function ComponentNavigation({ pathname, personal }: { pathname: string; personal: boolean }) {
  const { settings, failed } = useComponentSettingsState();
  return (
    <ul className="space-y-0.5">
      {components.map(entry => {
        const { id, label, icon: Icon, description, href } = entry;
        const current = isCurrent(entry, pathname);
        const setting = settings?.components.find(item => item.id === id);
        const status = entry.personal && !personal ? 'Sign in with Casdoor'
          : !setting ? (failed ? 'Settings unavailable' : 'Loading…')
          : !setting.available ? 'Disabled by server'
          : !setting.enabled ? 'Off in Settings' : null;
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
            {!status
              ? <Link href={href} aria-label={label} aria-describedby={id + '-hint'} aria-current={current ? 'page' : undefined}
                  className={`flex items-start gap-3 rounded-md px-3 py-2 text-sm hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 dark:hover:bg-slate-800 ${
                    current ? 'bg-sky-50 text-sky-900 dark:bg-sky-950/50 dark:text-sky-100' : 'text-slate-700 dark:text-slate-200'
                  }`}>{details}</Link>
              : status === 'Off in Settings'
                ? <Link href="/settings#components" aria-label={`Enable ${label} in Settings`}
                    className="flex items-start gap-3 rounded-md px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 dark:text-slate-300 dark:hover:bg-slate-800">{details}</Link>
                : <div className="flex items-start gap-3 rounded-md px-3 py-2 text-sm text-slate-500 dark:text-slate-400">{details}</div>}
          </li>
        );
      })}
    </ul>
  );
}
