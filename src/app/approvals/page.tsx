import { SiteNav } from '@/components/site-nav';
import { ApprovalBoard } from '@/components/approvals/board';
import { approvalNotice } from './approval-access';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Approvals · Personal Context Protocol' };

export default async function ApprovalsPage({ searchParams }: { searchParams: { id?: string | string[] } }) {
  const id = typeof searchParams.id === 'string' ? searchParams.id : '';
  const notice = await approvalNotice();
  return (
    <>
      <SiteNav />
      <main className="mx-auto max-w-7xl px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
        {notice ?? <ApprovalBoard key={id} initialId={id} />}
      </main>
    </>
  );
}
