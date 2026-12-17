import { compareItems, type ApprovalItem, type HumanRequest, type Recommendation } from '@/lib/approval/contract';

export type Section = 'inbox' | 'history';
export const filters = {
  all: 'All questions', open: 'Needs a decision', urgent: 'Urgent', restricted: 'Individual review',
  unscored: 'Unmeasured',
};
export type Filter = keyof typeof filters;
export const labels: Record<ApprovalItem['state'], string> = {
  open: 'Needs a decision', clarification: 'Waiting for agent', offline: 'Agent offline',
  answered: 'Answered', claimed: 'Claimed', consumed: 'Consumed', local: 'Local action required',
  expired: 'Expired', cancelled: 'Cancelled',
};

export function sectionFor({ state }: ApprovalItem): Section {
  return ['answered', 'claimed', 'expired', 'cancelled', 'consumed', 'local'].includes(state) ? 'history' : 'inbox';
}

export function unsupportedWait(item: ApprovalItem) {
  return item.state === 'local' && !item.history.some(entry => entry.action === 'local');
}

// Delivery can finish long after the owner made the decision.
export function historyTime(item: ApprovalItem) {
  return item.decision?.at ?? item.updated_at;
}

// Continue in the current order, wrapping once and skipping agent waits.
export function nextQuestion(visible: ApprovalItem[], previous: ApprovalItem) {
  const open = visible.filter(row => row.state === 'open');
  return open.find(row => compareItems(row, previous) > 0) ?? open[0];
}

export function filterQuestions(items: ApprovalItem[], section: Section, filter: Filter) {
  return items.filter(item => {
    if (sectionFor(item) !== section) return false;
    const { question } = item;
    if (filter === 'open' && item.state !== 'open') return false;
    if (filter === 'urgent' && question.urgency !== 'urgent') return false;
    if (filter === 'restricted' && question.impact === 'normal') return false;
    if (filter === 'unscored' && item.uncertainty != null) return false;
    return true;
  }).sort((a, b) => {
    if (section === 'history') return Date.parse(historyTime(b)) - Date.parse(historyTime(a))
      || a.id.localeCompare(b.id);
    return compareItems(a, b);
  });
}

type Skipped = { id: string; reason: string };
export const previewLimit = 100;

// Use the server's latest state (including expiry and device availability)
// for the inbox count. The server checks eligibility on preview and confirm.
function exclusion({ state, question }: ApprovalItem) {
  if (state !== 'open') return labels[state];
  if (question.impact !== 'normal') return 'Individual review required';
  if (!question.recommended_id || !question.options.some(option => option.id === question.recommended_id)) {
    return 'No recommendation';
  }
  return null;
}

export function planReview(rows: ApprovalItem[]) {
  const candidates: ApprovalItem[] = [];
  const excluded: Skipped[] = [];
  for (const row of rows) {
    const reason = exclusion(row);
    if (reason) excluded.push({ id: row.id, reason });
    else candidates.push(row);
  }
  // Keep the entire filtered scope visible even when ineligible rows alone
  // would push the request over the limit. Never truncate the candidates.
  const requested = !candidates.length || candidates.length > previewLimit ? []
    : rows.length <= previewLimit ? rows : candidates;
  return { rows, candidates, excluded, requested };
}
export type ReviewPlan = ReturnType<typeof planReview>;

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
  if (rows.size !== items.length || !review.preview_id || !Number.isFinite(Date.parse(review.expires_at))
    || !Array.isArray(review.eligible) || !Array.isArray(review.skipped)) return false;
  for (const { id, revision, choice_id } of review.eligible) {
    const item = rows.get(id);
    if (!item || item.revision !== revision || exclusion(item) || item.question.recommended_id !== choice_id) return false;
    rows.delete(id);
  }
  for (const skip of review.skipped) if (!rows.delete(skip.id)) return false;
  return rows.size === 0;
}

// Add only exclusions to the server response. The eligible list, its order
// and the bound preview ID must survive unchanged through confirmation.
export function completeReview(plan: ReviewPlan, review: Review): Review | null {
  if (!plan.requested.length || !checkReview(plan.requested, review)) return null;
  if (plan.rows.length <= previewLimit) return review;
  const combined = { ...review, skipped: [...review.skipped, ...plan.excluded] };
  return checkReview(plan.rows, combined) ? combined : null;
}

export function formatTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
