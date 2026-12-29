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
    new TextEncoder().encode(doc.content).length <= 65536;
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
