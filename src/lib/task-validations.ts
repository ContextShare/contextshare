import { z } from 'zod';

// Priority is an optional small integer 0-3 (p0 highest urgency); null = unset.
const priority = z.number().int().min(0).max(3).nullable();

// Expected turns is the single progress input a human edits; null clears it.
const expectedTurns = z.number().int().min(0).max(100000).nullable();

// Optional ISO-8601 deadline, or null to clear.
const dueAt = z.string().datetime().nullable();

// Both UI edits and sync writes distinguish an omitted field from a reset.
export const taskSchedule = {
  priority: priority.optional(),
  expected_turns: expectedTurns.optional(),
  due_at: dueAt.optional(),
};

export const createTaskSchema = z.object({
  title: z.string().max(200).optional(),
  description: z.string().max(4000).optional(),
  // Category (folder/topic). Omit both topic_id and parent_id for an
  // unassigned task; a subtask (parent_id) inherits its parent's category.
  topic_id: z.string().min(1).nullable().optional(),
  parent_id: z.string().min(1).nullable().optional(),
  ...taskSchedule,
  // Repo-tag projects. `primary_project_id` must be inside `project_ids`.
  project_ids: z.array(z.string().min(1)).max(50).optional(),
  primary_project_id: z.string().min(1).nullable().optional(),
});

export const updateTaskSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().max(4000).optional(),
    // Older imported briefs may exceed the editor's current write limit.
    expected_description: z.string().max(65536).nullable().optional(),
    topic_id: z.string().min(1).nullable().optional(),
    parent_id: z.string().min(1).nullable().optional(),
    completed: z.boolean().optional(),
    ...taskSchedule,
    position: z.number().optional(),
  })
  .refine(
    (value) => Object.values(value).some((v) => v !== undefined),
    'At least one task field is required',
  )
  .refine(
    (value) => value.expected_description === undefined || value.description !== undefined,
    'The original description can only accompany a description update',
  );

export const setTaskProjectsSchema = z.object({
  project_ids: z.array(z.string().min(1)).max(50),
  primary_project_id: z.string().min(1).nullable().optional(),
  only_if_unassigned: z.literal(true).optional(),
});

export const addTaskResourceSchema = z.object({
  title: z.string().min(1).max(200),
  url: z.string().min(1).max(2000),
  kind: z.enum(['doc', 'remote', 'local']).optional(),
  source: z.enum(['agent', 'human']).optional(),
});

export const boardNameSchema = z.object({
  name: z.string().min(1).max(100),
});

export const linkTaskSessionSchema = z.object({
  session_id: z.string().min(1),
});

export const revertTaskVersionSchema = z.object({ confirm: z.literal(true) });

export const taskRevisionSchema = z.object({
  title: z.string().min(1).max(200).refine(text=>text.trim()===text),
  description: z.string().min(1).max(4000).nullable(),
  priority,
  expected_turns: expectedTurns,
  due_at: dueAt,
  completed: z.boolean(),
}).strict();

// Restoring a historical task only accepts the fields exposed in its editor.
// Omitting draft restores the original version directly from the database.
export const saveTaskRevisionSchema = z.object({
  confirm: z.literal(true),
  version_id: z.string().regex(/^tver_[0-9a-f]{32}$/),
  expected_revision: z.string().regex(/^[0-9]{1,10}$/),
  draft: taskRevisionSchema.optional(),
}).strict();

export type SaveTaskRevision = z.infer<typeof saveTaskRevisionSchema>;
