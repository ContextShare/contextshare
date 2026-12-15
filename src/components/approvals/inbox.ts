import { compareItems, type ApprovalItem, type HumanRequest, type Recommendation } from '@/lib/approval/contract';

export type Section = 'inbox' | 'history';
export const filters = {
  all: 'All questions', open: 'Needs a decision', urgent: 'Urgent', restricted: 'Individual review',
  unscored: 'Unscored',
};
export type Filter = keyof typeof filters;
export const labels: Record<ApprovalItem['state'], string> = {
  open: 'Needs a decision', clarification: 'Waiting for agent', offline: 'Agent offline',
  answered: 'Answered', claimed: 'Claimed', consumed: 'Consumed', local: 'Local action required',
  expired: 'Expired', cancelled: 'Cancelled',
};

export function sectionFor({ state }: ApprovalItem): Section {
  return ['expired', 'cancelled', 'consumed', 'local'].includes(state) ? 'history' : 'inbox';
}

export function unsupportedWait(item: ApprovalItem) {
  return item.state === 'local' && !item.history.some(entry => entry.action === 'local');
}

export function filterQuestions(items: ApprovalItem[], section: Section, filter: Filter, query: string) {
  const term = query.trim().toLowerCase();
  return items.filter(item => {
    if (sectionFor(item) !== section) return false;
    const { question } = item;
    if (filter === 'open' && item.state !== 'open') return false;
    if (filter === 'urgent' && question.urgency !== 'urgent') return false;
    if (filter === 'restricted' && question.impact === 'normal') return false;
    if (filter === 'unscored' && item.uncertainty != null) return false;
    return !term || [question.title, question.where, item.id, item.agent, item.device_id,
      item.session_id, item.task_id, item.project_id].some(value => value?.toLowerCase().includes(term));
  }).sort((a, b) => {
    if (section === 'history') return Date.parse(b.updated_at) - Date.parse(a.updated_at) || a.id.localeCompare(b.id);
    return compareItems(a, b);
  });
}

type Skipped = { id: string; reason: string };
export type Review = {
  preview_id: string;
  expires_at: string;
  eligible: Recommendation[];
  skipped: Skipped[];
};
export type BatchResult = { accepted: string[]; skipped: Skipped[] };
export type ResponseAction = Extract<HumanRequest, {action: 'answer' | 'clarify' | 'local'}>;

// A frozen preview can contain exclusions too. Losing visibility of any
// original row invalidates that dialog, while later arrivals stay outside it.
export function reviewVisible(rows: ApprovalItem[], current: ApprovalItem[]) {
  const visible = new Set(current.map(item => item.id));
  return rows.every(row => visible.has(row.id));
}

// A preview must describe the exact questions on screen before the user can confirm it.
export function checkReview(items: ApprovalItem[], review: Review) {
  const rows = new Map(items.map(item => [item.id, item]));
  if (!review.preview_id || !Number.isFinite(Date.parse(review.expires_at))
    || !Array.isArray(review.eligible) || !Array.isArray(review.skipped)) return false;
  for (const { id, revision, choice_id } of review.eligible) {
    const item = rows.get(id);
    if (!item || item.revision !== revision || item.state !== 'open' || item.question.impact !== 'normal'
      || item.question.recommended_id !== choice_id || !item.question.options.some(o => o.id === choice_id)) return false;
    rows.delete(id);
  }
  for (const skip of review.skipped) if (!rows.delete(skip.id)) return false;
  return rows.size === 0;
}

export function formatTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
