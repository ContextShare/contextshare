export type AttachmentFile = {
  id: string;
  name: string;
  session_id: string;
  session_title: string;
  message_id: string;
  ordinal: number;
  mime: string;
  size: number;
  created_at: string;
  sha256: string;
};

export type StorageMap = {
  configured: boolean;
  container: string | null;
  host: string | null;
  mounted: boolean | null;
  available_bytes: number | null;
  capacity_bytes: number | null;
};

type ArtifactFolder = {id: string; title: string; count: number};

export type ArtifactStorage = { task: StorageMap; attachments: StorageMap };
export type StorageStatus = Pick<StorageMap, 'configured' | 'mounted'>;

export type ArtifactListing = {
  storage: StorageStatus;
  references: number;
  objects: number;
  sessions: number;
  bytes: number;
  folders: ArtifactFolder[];
  selected_folder: ArtifactFolder | null;
  folder_total: number;
  folder_page: number;
  total: number;
  page: number;
  limit: number;
  files: AttachmentFile[];
};

export const artifactSorts = ['recent', 'name', 'size'] as const;
export type ArtifactSort = (typeof artifactSorts)[number];
export const folderPageSize = 12;
export const filePageSize = 20;
