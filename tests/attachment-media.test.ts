import { afterEach, expect, it, vi } from 'vitest';
import * as media from '@/components/attachment-media';
import { MessageMedia } from '@/components/dashboard/message-media';
import { playbackKind } from '@/lib/media-types';
import { expectFragments, renderHtml } from './render-html';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const audio = ['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/flac', 'audio/mp4', 'audio/aac'];
const video = ['video/mp4', 'video/webm'];

it('renders the accepted media types with labelled controls and links only inline images', () => {
  function render(type: string, inline = false) {
    return renderHtml(media.AttachmentMedia, {source:{type,url:'blob:preview'},name:'recording',inline});
  }
  for (const type of [...audio, ...video]) {
    const kind = audio.includes(type) ? 'audio' : 'video';
    expect(playbackKind(type)).toBe(kind);
    expectFragments(render(type), '<' + kind, 'controls', 'aria-label="recording"', 'src="blob:preview"');
  }
  for (const type of ['image/png', 'image/gif', 'image/jpeg', 'image/webp']) {
    expectFragments(render(type,true), 'href="blob:preview"', 'rel="noreferrer"', 'alt="recording"');
    expect(render(type)).not.toContain('href=');
  }
  for (const type of ['text/html','image/svg+xml','audio/unknown','video/unknown']) {
    expect(playbackKind(type)).toBeUndefined();
    expect(render(type,true)).not.toContain('blob:preview');
  }
});

it('keeps a playable sibling and offers retry only for the failed file', () => {
  const retry = vi.fn();
  vi.spyOn(media,'useAttachmentSource').mockImplementation(id => id === 'ok'
    ? {source:{type:'audio/flac',url:'blob:one'},failed:false,retry}
    : {source:undefined,failed:true,retry});
  const items = ['ok','missing'].map(id => ({id,messageId:'one',filename:id,sizeBytes:8,mimeType:'image/jpeg'}));
  const html = renderHtml(MessageMedia, {items});
  expectFragments(html, 'Voice message', '<audio', 'src="blob:one"', 'Unable to load missing', 'Retry');
  expect(html).not.toContain('<img');
});

function download() {
  vi.stubGlobal('document', {cookie:'__Host-pcp_csrf=original'});
  vi.stubGlobal('localStorage', {getItem: () => null});
  const fetch = vi.fn().mockResolvedValue(new Response('data', {headers:{'Content-Type':'Audio/MP4; codecs=aac'}}));
  vi.stubGlobal('fetch', fetch);
  const create = vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:private');
  const revoke = vi.spyOn(URL,'revokeObjectURL').mockImplementation(() => {});
  return {fetch,create,revoke,controller:new AbortController()};
}

it('reads only the authenticated attachment, normalizes the response type and releases its URL', async () => {
  const {controller,fetch,revoke} = download();
  const source = await media.loadAttachment('a/b',4,controller.signal,() => true);
  expect(fetch).toHaveBeenCalledWith('/api/v1/attachments/a%2Fb/content', {
    headers:{'X-PCP-CSRF':'original'}, signal:controller.signal, cache:'no-store', redirect:'error',
  });
  expect(source).toEqual({url:'blob:private',type:'audio/mp4'});
  expect(revoke).not.toHaveBeenCalled();
  controller.abort();
  expect(revoke).toHaveBeenCalledWith(source.url);
});

it.each(['owner','changed','cancelled','size','denied'])('never exposes attachment bytes after %s', async reason => {
  const {controller,fetch,create} = download();
  if (reason === 'denied') fetch.mockResolvedValue(new Response('data',{status:403}));
  let current = reason !== 'owner';
  const result = media.loadAttachment('id',reason === 'size' ? 5 : 4,controller.signal,() => current);
  if (reason === 'changed') current = false;
  if (reason === 'cancelled') controller.abort();
  await expect(result).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(reason === 'owner' ? 0 : 1);
  expect(create).not.toHaveBeenCalled();
});
