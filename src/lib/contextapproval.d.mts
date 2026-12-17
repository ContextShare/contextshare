import type { Question, ApprovalItem } from './approval/contract';
export function uncertainty(options: Question['options']): number | null;
export function compareItems(a: ApprovalItem, b: ApprovalItem): number;
