import { cookies } from 'next/headers';
import { approvalComponent } from '@/lib/approval/component';
import { ownerApproval } from '@/lib/approval/preference';
import { lookupWebSession, SESSION_COOKIE } from '@/lib/web-session';

/** Direct links bypass navigation. Keep anonymous and expired sessions on
 * the existing sign-in path. This never loads a question or a message. */
export async function approvalNotice() {
  const cookie = cookies().get(SESSION_COOKIE)?.value;
  if (!cookie) return null;
  let reason: string | null;
  try {
    const login = await lookupWebSession(cookie);
    if (!login.found) return null;
    reason = (await ownerApproval(login.user.userId)).reason;
  } catch {
    reason = 'Approval settings are unavailable. Check again before making a decision.';
  }
  if (!reason) return null;
  return <section className="space-y-3">
    <h1 className="text-2xl font-semibold">Approvals unavailable</h1>
    <p role="status">{reason}</p>
    {approvalComponent().enabled && <a className="inline-block text-sky-700 underline dark:text-sky-300"
      href="/settings#components-heading">Component settings</a>}
  </section>;
}
