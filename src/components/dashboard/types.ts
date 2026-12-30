export interface Topic {
  id: string;
  title: string;
  description: string | null;
  archived: boolean;
  createdAt?: string;
  session_count: number;
}

export interface Session {
  id: string;
  parent_session_id?: string | null;
  topic_id: string | null;
  task_id: string | null;
  project_id: string | null;
  device_id: string | null;
  agent_name: string | null;
  resume_url?: string;
  title: string;
  public?: boolean;
  mode?: 'wild' | 'exact' | 'locked';
  archived: boolean;
  created_at: string;
  updated_at?: string;
  last_message_at: string | null;
  review_generation?: number | null;
}

export interface Message {
  id: string;
  ordinal: number;
  role: string;
  content: string;
  provider: string | null;
  BaseModel?: string | null;
  base_model?: string | null;
  observedAt?: string;
  observed_at?: string;
  providerTimestamp?: string | null;
  provider_timestamp?: string | null;
  sourceJson?: unknown;
  metadataJson?: unknown;
}

export interface EventLog {
  id: string;
  action: string;
  actor: string;
  createdAt?: string;
  created_at?: string;
  detailsJson?: Record<string, unknown>;
}
