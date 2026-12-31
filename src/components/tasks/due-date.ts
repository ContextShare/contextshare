/** Native date inputs use the UTC calendar day, independent of the viewer's time zone. */
export function dueDateInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
}

/** Keep the exact saved time on an unchanged day. New dates are due at the end of the UTC day. */
export function dueAtFromInput(day: string, saved: string | null): string | null {
  if (!day) return null;
  return day === dueDateInput(saved) ? saved : `${day}T23:59:59.000Z`;
}
