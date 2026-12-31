const audio = new Set(['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/flac', 'audio/mp4', 'audio/aac']);
const video = new Set(['video/mp4', 'video/webm']);

// Keep browser playback and outbound acceptance in sync without importing server codecs.
export function playbackKind(mime: string) {
  if (audio.has(mime)) return 'audio';
  if (video.has(mime)) return 'video';
}
