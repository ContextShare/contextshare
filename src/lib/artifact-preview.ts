import { z } from 'zod';

const text = (limit: number) => z.string().trim().min(1).max(limit);
export const demoReference = z.object({
  asset_id: z.string().uuid().toLowerCase(),
  version: z.number().int().min(1).max(1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type DemoReference = z.infer<typeof demoReference>;

const sampleLabel = text(96).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u);
const sampleRow = z.object({
  title: sampleLabel, subtitle: text(240), group: sampleLabel,
  status: sampleLabel, tone: z.enum(['neutral', 'info', 'success', 'attention']),
  details: z.array(z.object({label: sampleLabel, value: text(480)}).strict()).min(1).max(8),
}).strict();
// A small vocabulary of local controls. All supplied strings render as
// plain text, including Markdown, URLs, and anything resembling markup.
export const demoSchema = z.object({
  format: z.literal('contextshare.ui-demo.v1'), sample: z.literal(true), title: sampleLabel,
  views: z.array(z.object({
    label: sampleLabel, layout: z.enum(['table', 'timeline', 'board']),
    columns: z.tuple([sampleLabel, sampleLabel, sampleLabel]),
    rows: z.array(sampleRow).min(1).max(60),
  }).strict()).min(1).max(6),
}).strict().refine(demo => new Set(demo.views.map(v => v.label)).size === demo.views.length);
export type DemoDocument = z.infer<typeof demoSchema>;


export type PreviewSource = {task: string; pin: DemoReference; approval?: string};
export type PreviewDocument = {
  file: {id: string; name: string; version: number; sha256: string};
  content: string;
};
export type Visual = {kind: 'demo'; page: DemoDocument} | {kind: 'html'; html: string};

const taskId = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,255}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Private approval uploads use a separate UUIDv8 namespace. Task files
// continue to use their generated UUIDv4 identifiers and version histories.
export function approvalUpload(pin: DemoReference) {
  return pin.asset_id[14] === '8';
}

export type ApprovalFolderQuery = {approval?:string; project?:string; task?:string; page:number};
export type ApprovalFolder = {
  id:string; title:string; task_id:string; task_title:string; project_id:string | null;
  project_name:string | null; file_count:number;
  pin_project?: {id:string; name:string};
};
export type ApprovalFolderData = {
  folder:ApprovalFolder;
  files:{name:string; revision:number; label:string; option_id:string; size:number; pin:DemoReference}[];
} | {folders:ApprovalFolder[]; total:number; page:number; limit:number};

export function approvalFolderQuery(params: URLSearchParams): ApprovalFolderQuery | null {
  const folder = params.get('approval_folder');
  const allowed = folder === 'all' ? ['approval_folder','task_id','project_id','page'] : ['approval_folder'];
  if (Array.from(params.keys()).some(k => !allowed.includes(k) || params.getAll(k).length !== 1)) return null;
  if (folder !== 'all') return folder && uuid.test(folder) ? {approval:folder.toLowerCase(),page:1} : null;
  const project = params.get('project_id') ?? undefined;
  const task = params.get('task_id') ?? undefined;
  const page = params.get('page') ?? '1';
  if ((project !== undefined && (task !== undefined || !taskId.test(project))) ||
      (task !== undefined && !taskId.test(task)) || !/^[1-9]\d{0,8}$/.test(page)) return null;
  return {task,project,page:Number(page)};
}

export function approvalFolderParams({approval,task,project,page}: Partial<ApprovalFolderQuery> = {}) {
  const params = new URLSearchParams({approval_folder:approval ?? 'all'});
  if (project) params.set('project_id',project);
  if (task) params.set('task_id',task);
  if (page && page !== 1) params.set('page',String(page));
  return params;
}

export function approvalFolderLink(query: Partial<ApprovalFolderQuery> = {}) {
  return '/artifacts?' + approvalFolderParams(query);
}

// Pinned links never fall back to the current head. Return null for an
// invalid pin and undefined for an ordinary, unversioned folder/file URL.
export function previewSource(params: URLSearchParams): PreviewSource | null | undefined {
  if (!['version','sha256','approval_id'].some(key => params.has(key))) return undefined;
  const allowed = ['task_id','file_id','version','sha256','approval_id'];
  if (Array.from(params.keys()).some(k => !allowed.includes(k) || params.getAll(k).length !== 1)) return null;
  const task = params.get('task_id') || '';
  const approval = params.get('approval_id') ?? undefined;
  const version = params.get('version') || '';
  const pin = demoReference.safeParse({asset_id: params.get('file_id'), version: Number(version), sha256: params.get('sha256')});
  if (!taskId.test(task) || !/^[1-9]\d{0,3}$/.test(version) || !pin.success ||
      (approval !== undefined && !uuid.test(approval))) return null;
  if (approvalUpload(pin.data) && (!approval || pin.data.version !== 1)) return null;
  return {task, approval, pin: pin.data};
}

export function previewLink({task, pin, approval}: PreviewSource, api = false) {
  const params = new URLSearchParams();
  if (!api) {
    params.set('task_id', task);
    params.set('file_id', pin.asset_id);
  }
  params.set('version', String(pin.version));
  params.set('sha256', pin.sha256);
  if (approval) params.set('approval_id', approval);
  const path = api ? '/api/v1/artifacts/tasks/' + encodeURIComponent(task) + '/' + encodeURIComponent(pin.asset_id)
    : '/artifacts';
  return path + '?' + params;
}

export function matchesPin(value: unknown, pin: DemoReference): value is PreviewDocument {
  const doc = value as Partial<PreviewDocument> | null;
  return !!doc?.file && doc.file.id === pin.asset_id && doc.file.version === pin.version &&
    doc.file.sha256 === pin.sha256 && typeof doc.file.name === 'string' && typeof doc.content === 'string' &&
    new TextEncoder().encode(doc.content).length <= (approvalUpload(pin) ? 16384 : 65536);
}

export function parseDemo(value: unknown, pin: DemoReference): DemoDocument | null {
  if (!matchesPin(value, pin) || !/\.json$/i.test(value.file.name)) return null;
  const result = visualFor(value.file.name, value.content);
  return result?.kind === 'demo' ? result.page : null;
}

export function visualFor(name: string, content: string): Visual | null {
  if (!content.trim() || new TextEncoder().encode(content).length > 65536) return null;
  if (/\.html$/i.test(name)) return {kind: 'html', html: content};
  if (!/\.json$/i.test(name)) return null;
  try {
    const parsed = demoSchema.safeParse(JSON.parse(content.replace(/^\ufeff/, '')));
    return parsed.success ? {kind: 'demo', page: parsed.data} : null;
  } catch { return null; }
}
