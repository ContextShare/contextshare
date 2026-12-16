import { Save, X } from 'lucide-react';
import { assetLimits, validAssetName, type AssetDocument, type AssetFolder } from '@/lib/task-assets/contract';
import { button, bytes, control, panel, primary, subtle } from './display';

export type Draft = {name: string; content: string; saved?: AssetDocument};

export const changed = (draft?: Draft) => !!draft && (draft.saved
  ? draft.saved.content !== draft.content : !!draft.name || !!draft.content);

export function TaskEditor({draft, folder, saving, error, conflict, edit, save, close, reload}: {
  draft: Draft; folder: AssetFolder; saving: boolean; error?: string; conflict: boolean;
  edit: (draft: Draft) => void; save: () => void; close: () => void; reload: () => void;
}) {
  const saved = draft.saved?.file;
  const size = new TextEncoder().encode(draft.content).length;
  const task = folder.task;
  const tooBig = size > assetLimits.bytes;
  const validName = !!saved || validAssetName(draft.name);
  const full = task.changes >= assetLimits.changes || task.written_bytes + size > assetLimits.writtenBytes ||
    (!saved && task.file_count >= assetLimits.files);
  const canSave = folder.storage.mounted && changed(draft) && validName && !tooBig && !full && !conflict && !saving;
  return <section aria-label="Task file editor" className={panel + ' space-y-4 p-4 sm:p-5'}>
    <header className="flex min-w-0 items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="break-all font-semibold">{saved ? saved.name : 'New private file'}</h3>
        <p className={'mt-1 text-xs ' + subtle}>{saved && 'Version ' + saved.version + ' · '}
          {changed(draft) ? 'Unsaved changes' : saved ? 'Saved' : 'Enter text to save on this task'}</p>
      </div>
      <button className={button} type="button" aria-label="Close editor" disabled={saving} onClick={close}>
        <X size={16} aria-hidden />
      </button>
    </header>
    {!saved && <div className="space-y-1">
      <label htmlFor="asset-name" className="block text-sm font-medium">Filename</label>
      <input id="asset-name" className={control+' w-full sm:max-w-lg'} placeholder="handoff.md" value={draft.name}
        maxLength={assetLimits.name} autoComplete="off" spellCheck={false} readOnly={saving}
        aria-describedby="asset-name-help" aria-invalid={!!draft.name && !validName}
        onChange={event => edit({...draft,name:event.target.value})} />
      <p id="asset-name-help" className={'text-xs ' + (draft.name && !validName ? 'text-red-600 dark:text-red-300' : subtle)}>
        Use a short name ending in .txt, .md or .json. Start with a letter or number. No paths.
      </p>
    </div>}
    <div className="space-y-2">
      <label htmlFor="asset-text" className="block text-sm font-medium">File contents</label>
      <textarea id="asset-text" rows={12} readOnly={saving} spellCheck={false} autoComplete="off" autoCapitalize="off"
        aria-describedby="asset-size" aria-invalid={tooBig} maxLength={assetLimits.bytes+2}
        className={control+' block w-full resize-y py-3 font-mono text-sm leading-6 [tab-size:2]'}
        placeholder="Write a short private note for this task…" value={draft.content}
        onDrop={event => event.preventDefault()} onChange={event => edit({...draft,content:event.target.value})} />
      <p id="asset-size" className={'text-xs ' + (tooBig ? 'text-red-600 dark:text-red-300' : subtle)}>
        {size.toLocaleString()} of {assetLimits.bytes.toLocaleString()} bytes · UTF-8
        {tooBig && ' · Shorten the text before saving.'}
      </p>
    </div>
    {conflict ? <div role="alert" className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
      <p>A newer version was saved. Your draft is still here. Save it under a new name or reload the saved version.</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" disabled={saving || task.file_count >= assetLimits.files}
          onClick={() => edit({name:'',content:draft.content})}>Save as new file</button>
        <button className={button} type="button" disabled={saving} onClick={reload}>Reload saved version</button>
      </div>
    </div> : error || full ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">
      {error ?? 'This save exceeds the task’s private storage limit.'}</p> : null}
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={primary} disabled={!canSave} onClick={save}>
        <Save size={15} aria-hidden />{saving ? 'Saving…' : 'Save file'}
      </button>
      <button type="button" className={button} disabled={saving} onClick={close}>Cancel</button>
      <p className={'text-xs ' + subtle}>Only you can read this file. Changes stay in this tab until you save.</p>
    </div>
  </section>;
}
