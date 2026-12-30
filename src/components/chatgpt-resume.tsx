import { ExternalLink } from 'lucide-react';

type Recording = {agent_name:string | null; resume_url?:string};
const conversation = /^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function ChatGPTResume({session}: {session:Recording}) {
  const url = session.resume_url;
  if (session.agent_name !== 'chatgpt-web' || typeof url !== 'string' || !conversation.test(url)) return null;
  return <a href={url} target="_blank" rel="noopener noreferrer"
    className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-sky-700 hover:bg-sky-50 hover:underline focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-sky-300 dark:hover:bg-sky-950">
    Resume in ChatGPT <ExternalLink size={14} aria-hidden />
  </a>;
}
