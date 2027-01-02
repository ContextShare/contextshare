import { Download, ExternalLink, Globe2, Import } from 'lucide-react';
import { button, link, panel, quiet } from '@cdk/styles';
import type { WebPluginProvider } from '@/lib/web-plugins-contract';
import { ContextHelp } from '../context-help';

// The server identifies supported providers. Only reviewed, local definitions
// supply install destinations or permission copy for browser navigation.
export const webClients = {
  chatgpt: {
    name: 'ChatGPT', source: 'https://chatgpt.com/', installer: '/contextshare-chatgpt.user.js',
    settings: '#chatgpt-import', manage: '/api/v1/chatgpt-import',
    access: 'Import visible conversations, branch details and available activity for 30 days.',
  },
} satisfies Record<WebPluginProvider, {name: string; source: string; installer: string; settings: string; manage: string; access: string}>;

export function WebPluginSetup({ provider, compact = false }: { provider: WebPluginProvider; compact?: boolean }) {
  const client = webClients[provider];
  return <section aria-label={client.name + ' web plugin'}
    className={panel + ' flex flex-wrap items-center justify-between gap-3 p-4 text-sm'}>
    <div className="min-w-0 flex-1 basis-56">
      <div className="flex items-center gap-2">
        <Globe2 aria-hidden size={17} />
        <h2 className="font-semibold">{client.name} <span className={quiet + ' font-normal'}>· Web plugin</span></h2>
        <ContextHelp label={client.name + ' web plugin'}
          help="Install in Tampermonkey. Choose Bind in the chat, then enter the code in ContextShare. The browser keeps its import credential. Use one browser profile per account." />
      </div>
      <p className={quiet + ' mt-1'}>Open {client.name} and choose <strong>Sync → Bind</strong>.</p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <a className={button} href={client.installer} target="_blank" rel="noopener noreferrer">
        <Download size={15} aria-hidden />Install userscript
      </a>
      <a className={button} href={client.source} target="_blank" rel="noopener noreferrer">
        <ExternalLink size={15} aria-hidden />Open {client.name}
      </a>
      <a className={link + ' inline-flex min-h-11 items-center gap-1 px-1'}
        href={compact ? '#installed-plugins' : client.settings}>
        <Import size={15} aria-hidden />{compact ? 'Connections' : 'Import history'}
      </a>
    </div>
  </section>;
}
