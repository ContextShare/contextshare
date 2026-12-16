export type Usage = {
  input: number | null;
  output: number | null;
  cached: number | null;
  reasoning: number | null;
  total: number | null;
};

export type Action = 'turn_ttft' | 'model_wait' | 'api_retry' | 'streaming' | 'queue' | 'compaction' |
  'idle' | 'agent_wait' | 'command_poll' | 'user_wait' | 'sleep';

export type StatEvent = {
  action?: Action;
  key: string;
  kind: 'round' | 'message' | 'model' | 'tool';
  round_key?: string;
  message_id: string;
  sequence: number;
  state: 'complete' | 'running' | 'failed' | 'cancelled' | 'unknown';
  start_ms?: number;
  end_ms?: number;
  duration_ms?: number;
  tool?: string;
  usage?: Partial<Record<keyof Usage, number>>;
};

export type TimelineMessage = {
  id: string;
  ordinal: number;
  role: string;
  providerTimestamp?: string | null;
  provider_timestamp?: string | null;
  observedAt?: string | null;
  observed_at?: string | null;
};

export type TimelineRow = {
  action?: Action;
  key: string;
  kind: StatEvent['kind'];
  state: StatEvent['state'];
  round: number;
  messageId: string;
  ordinal: number;
  role: string;
  tool: string | null;
  startMs: number | null;
  endMs: number | null;
  durationMs: number | null;
  usage: Usage;
  timeSource: 'provider' | 'recorded' | 'observed' | 'unavailable';
  measured: number;
};

export type Timeline = {
  rows: TimelineRow[];
  startMs: number | null;
  endMs: number | null;
  elapsedMs: number | null;
  activeMs: number | null;
  rounds: number;
  messages: number;
  tools: number;
  models: number;
  usage: Usage;
  measured: number;
};

export function buildTimeline(messages: readonly TimelineMessage[], events?: readonly StatEvent[]): Timeline;
