import { SiteNav } from '@/components/site-nav';
import { ApprovalBoard } from '@/components/approvals/board';
import { TaskHistoryAccess } from '@/components/approvals/task-history-access';
import { approvalNotice } from './approval-access';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Approvals · Personal Context Protocol' };

export default async function ApprovalsPage({ searchParams }: { searchParams: { id?: string | string[]; bridge?: string | string[] } }) {
  const id = typeof searchParams.id === 'string' ? searchParams.id : '';
  const bridge = typeof searchParams.bridge === 'string' ? searchParams.bridge : '';
  const notice = await approvalNotice();
  return (
    <>
      <SiteNav />
      <main className="mx-auto max-w-7xl px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
        {notice}
        {bridge ? <>
          <a className="inline-block py-3 text-sm text-sky-700 underline dark:text-sky-300" href="/approvals">Back to Approvals</a>
          {!notice && <h1 className="text-2xl font-semibold">Review task bridge</h1>}
          <TaskHistoryAccess key={bridge} bridgeId={bridge} manageOnly={!!notice} />
        </> : notice ? <TaskHistoryAccess manageOnly /> : <ApprovalBoard key={id} initialId={id} />}
      </main>
    </>
  );
}
