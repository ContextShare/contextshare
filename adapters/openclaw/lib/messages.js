/** OpenClaw Pi messages, transcript envelopes and OpenAI message parts. */
import { createHash } from "node:crypto";

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const IMAGE_TYPE = /^image\/(?:jpeg|jpg|png|gif|webp|heif|heic|avif)$/i;

function milliseconds(value) {
  if (typeof value === "string") {
    if (/^\d{1,15}$/.test(value)) value = Number(value);
    else if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
      // Date.parse silently rolls dates such as February 30 into March.
      const day = new Date(value.slice(0, 10));
      if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) return undefined;
      value = Date.parse(value);
    } else return undefined;
  }
  // The service accepts UTC datetimes with a four-digit year.
  return Number.isSafeInteger(value) && value >= 0 && value <= 253402300799999 ? value : undefined;
}

/** Keep the native object intact. Only JSONL message records can wrap a message. */
export function normalizeMessage(row) {
  if (!row || typeof row !== "object") return null;
  if (typeof row.role === "string") return row;
  if (row.type !== "message" || typeof row.message?.role !== "string") return null;
  return {
    ...row.message,
    id: row.message.id ?? row.id,
    timestamp: milliseconds(row.message.timestamp) ?? milliseconds(row.timestamp),
  };
}

export function messageTimestamp(row) {
  const message = normalizeMessage(row) ?? row;
  const created = message?.created_at;
  const seconds = typeof created === "string" && /^\d{1,12}(?:\.\d+)?$/.test(created) ? Number(created) : created;
  return milliseconds(message?.timestamp) ?? (typeof seconds === "number"
    ? milliseconds(Math.round(seconds * 1000)) : milliseconds(seconds));
}

export function turnAnchor(message, index) {
  // Preserve the existing OpenClaw key on both live sync and operator replay.
  const timestamp = milliseconds(message.timestamp);
  if (timestamp !== undefined) return String(timestamp);
  // OpenAI timestamps only resolve to seconds. Prefer the message ID to avoid
  // merging two turns in one second. Do not put arbitrary IDs in the queue key.
  const id = message.id ?? message.message_id;
  if ((typeof id === "string" && id.trim()) || Number.isSafeInteger(id)) {
    return "m" + createHash("sha256").update(String(id)).digest("hex").slice(0, 32);
  }
  return String(messageTimestamp(message) ?? "i" + index);
}

export const hidden = (part) => part?.hidden === true || part?.redacted === true || part?.channel === "analysis" ||
  part?.thought === true || part?.reasoning === true;

function textPart(part) {
  if (typeof part === "string") return part;
  if (!part || hidden(part)) return "";
  if (part.type === "text" || part.type === "input_text" || part.type === "output_text") {
    if (typeof part.text === "string") return part.text;
    if (typeof part.text?.value === "string") return part.text.value;
  }
  if ((!part.type || part.type === "input_text") && typeof part.input_text === "string") return part.input_text;
  if ((!part.type || part.type === "output_text") && typeof part.output_text === "string") return part.output_text;
  return "";
}

export function textOf(content) {
  return Array.isArray(content) ? content.map(textPart).filter(Boolean).join("\n") : textPart(content);
}

function inlineImage(part) {
  if (hidden(part)) return null;
  if (part?.type === "image" && typeof part.data === "string") {
    if (part.mimeType && (typeof part.mimeType !== "string" || !IMAGE_TYPE.test(part.mimeType))) return null;
    return part.data;
  }
  if (part?.type !== "input_image" && part?.type !== "image_url") return null;
  const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
  if (typeof url !== "string") return null;
  const prefix = /^data:([^;,]{1,32});base64,/i.exec(url);
  return prefix && IMAGE_TYPE.test(prefix[1]) ? url.slice(prefix[0].length) : null;
}

/** Represent media-only turns even when bytes are unavailable or ineligible. */
export function mediaPlaceholder(content) {
  for (const part of Array.isArray(content) ? content : [content]) {
    if (!part || hidden(part)) continue;
    if (["image", "input_image", "image_url", "output_image"].includes(part.type)) return "[image]";
    if (["audio", "input_audio", "output_audio", "video", "file", "input_file"].includes(part.type)) return "[media]";
  }
  return "";
}

/** Accept bounded inline data only. Never read files, fetch URLs or copy filenames. */
export function userImages(content) {
  const images = [];
  let remaining = MAX_IMAGE_BYTES;
  for (const part of Array.isArray(content) ? content : [content]) {
    const data = inlineImage(part);
    if (!data || data.length % 4 || data.length > Math.ceil(remaining / 3) * 4) continue;
    if (images.some(image => image.data === data)) continue;
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > remaining || bytes.toString("base64") !== data) continue;
    remaining -= bytes.length;
    images.push({ name: "image-" + (images.length + 1), data });
    if (images.length === 4 || remaining === 0) break;
  }
  return images;
}

export function isVisibleMessage(message) {
  if (hidden(message) || (message.type && message.type !== "message")) return false;
  const kind = message.provenance?.kind;
  return kind !== "inter_session" && kind !== "internal_system";
}
