'use client';
import { AttachmentMedia, useAttachmentSource } from '@/components/attachment-media';

export type Attachment = { id: string; messageId: string; filename: string; sizeBytes: number; mimeType: string };
function MessageAttachment({item}: {item: Attachment}) {
  const {source, failed, retry} = useAttachmentSource(item.id, item.sizeBytes);
  if (source) return <AttachmentMedia source={source} name={item.filename} inline />;
  return failed ? <p role="alert" className="break-all text-sm">
    Unable to load {item.filename}. <button type="button" className="underline" onClick={retry}>Retry</button>
  </p> : null;
}

export function MessageMedia({ items }: { items: Attachment[] }) {
  return <div className="mt-2 flex flex-wrap gap-2">
    {items.map(item => <MessageAttachment key={item.id} item={item} />)}
  </div>;
}
