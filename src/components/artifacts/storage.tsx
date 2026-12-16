import { HardDrive, ArrowRight, Database, ChevronDown, Boxes, Files } from 'lucide-react';
import type { ArtifactListing } from '@/lib/artifacts';
import { bytes, panel, subtle, divider } from './display';

export function Mapping({ data }: { data: ArtifactListing }) {
  const s = data.storage;
  const capacity = s.capacity_bytes;
  const available = s.available_bytes;
  const locations = [
    {icon: Files, name: 'Attachment references', value: data.references.toLocaleString(), detail: bytes(data.bytes) + ' across ' + data.sessions.toLocaleString() + (data.sessions === 1 ? ' session' : ' sessions')},
    {icon: Boxes, name: 'Stored objects', value: data.objects.toLocaleString(), detail: 'Shared by matching content'},
    {icon: HardDrive, name: 'Container mount', value: !s.configured ? 'Unconfigured' : s.mounted === null ?
        'Unverified' : s.mounted ? 'Mounted' : 'No separate mount', detail: s.container ?? 'Storage path unavailable'},
  ];
  return <section aria-label="Attachment storage" className={panel}>
    <dl className="grid divide-y divide-slate-200 dark:divide-slate-700 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
      {locations.map(({icon: Icon, name, value, detail}) => <div key={name} className="min-w-0 p-4">
        <dt className={'flex items-center gap-2 text-xs font-medium ' + subtle}><Icon size={15} aria-hidden />{name}</dt>
        <dd className="mt-2 text-xl font-semibold tabular-nums">{value}</dd>
        <dd className={'mt-1 break-all text-xs ' + subtle}>{detail}</dd>
      </div>)}
    </dl>
    <details className={'border-t ' + divider}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium">
        <Database size={16} aria-hidden />Storage map
        <ChevronDown size={16} className="ml-auto" aria-hidden />
      </summary>
      <div className="space-y-3 px-4 pb-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          {s.host && <><div className="min-w-0"><span className={subtle}>Configured host directory</span>
            <code className="mt-1 block break-all text-xs">{s.host}</code></div><ArrowRight size={16} aria-hidden /></>}
          <div className="min-w-0"><span className={subtle}>Container directory</span>
            <code className="mt-1 block break-all text-xs">{s.container ?? 'Unconfigured'}</code></div>
          <ArrowRight size={16} aria-hidden />
          <div><span className={subtle}>Stored path</span><code className="mt-1 block text-xs">first two digits / SHA-256</code></div>
        </div>
        {capacity !== null && capacity > 0 && available !== null && <div>
          <p className="mb-1 text-xs">Shared filesystem · {bytes(available)} available of {bytes(capacity)}</p>
          <meter className="h-3 w-full" min="0" max={capacity} value={capacity-available} aria-label="Used filesystem space" />
        </div>}
        <p className={'max-w-4xl text-xs leading-5 ' + subtle}>
          Counts cover attachments in active sessions you can see. Each reference contributes its full file size.
          Matching content can share one stored object. Files here are read-only to preserve every message that links to them.
          {!s.host && ' Only signed-in administrators can see configured host paths.'}
        </p>
      </div>
    </details>
  </section>;
}
