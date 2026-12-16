export type TaskBridge = {
  id: string;
  reader_task_id: string;
  source_task_id: string;
  revision: number;
  state: 'pending' | 'approved' | 'denied' | 'revoked' | 'invalidated';
};

export type TaskBridgeList = {
  enabled: boolean;
  tasks: Array<{id: string; title: string; parent_id: string | null}>;
  bridges: TaskBridge[];
};
