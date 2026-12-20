import type { TaskItem } from './task-types';

export const taskRevisionKeys = ['title','description','priority','expected_turns','due_at','completed'] as const;
export type TaskRevisionFields = Pick<TaskItem,typeof taskRevisionKeys[number]>;
export type TaskRevision = {
  id:string;
  actor:string;
  created_at:string;
  action:'task.created'|'task.updated'|'task.reverted';
  saved:TaskRevisionFields;
};
export type TaskRevisionPage = {
  items:TaskRevision[];
  current:TaskRevisionFields;
  revision:string;
  next:string|null;
  read_only:boolean;
};

// Project both live and historical rows onto the same editable surface.
// The stored snapshot can also contain private identifiers and linked data.
export function revisionFields(row:TaskRevisionFields):TaskRevisionFields {
  const {title,description,priority,expected_turns,due_at,completed} = row;
  return {title,description,priority,expected_turns,due_at:due_at ? new Date(due_at).toISOString() : null,completed};
}

export function changedTaskFields(from:TaskRevisionFields,to:TaskRevisionFields) {
  return taskRevisionKeys.filter(key=>from[key]!==to[key]);
}
