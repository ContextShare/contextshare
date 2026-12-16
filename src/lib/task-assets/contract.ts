import type { AttachmentFile, StorageStatus } from '../artifacts';

export const assetLimits = {
  files: 32, bytes: 65_536, writtenBytes: 8_388_608, changes: 1024, page: 20, name: 96,
} as const;

export type AssetTask = {
  id: string;
  title: string;
  completed: boolean;
  file_count: number;
  attachment_count: number;
  bytes: number;
  written_bytes: number;
  changes: number;
};

export type TaskAsset = {
  id: string;
  name: string;
  version: number;
  sha256: string;
  size: number;
  created_at: string;
  updated_at: string;
};

export type AssetTaskListing = {
  tasks: AssetTask[];
  total: number;
  page: number;
  limit: number;
  storage: StorageStatus;
};

export type AssetFolder = {
  task: AssetTask;
  files: TaskAsset[];
  attachments: AttachmentFile[];
  attachment_page: number;
  attachment_total: number;
  attachment_limit: number;
  storage: StorageStatus;
};

export type AssetDocument = {file: TaskAsset; content: string};

// Only a label and download suggestion. No part of a name is used as a path.
export function validAssetName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= assetLimits.name &&
    value === value.normalize('NFC') && new TextEncoder().encode(value).length <= 240 &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]*\.(?:txt|md|json)$/iu.test(value) &&
    !/(?:\.\.| \.)/.test(value) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\./i.test(value);
}
