import { z } from 'zod';

// A portable document may contain any turn that fits in a browser import.
export const maxImportedBytes = 500 * 1024;
const encoder = new TextEncoder();

export const sessionMessageContent = z.string().refine(
  text => text.length <= maxImportedBytes && encoder.encode(text).length <= maxImportedBytes,
  `Message content exceeds ${maxImportedBytes / 1024} KiB of UTF-8 text.`,
);
