import { SiteNav } from '@/components/site-nav';
import { ApprovalBoard } from '@/components/approvals/board';

export const metadata = { title: 'Approvals · Personal Context Protocol' };

export default function ApprovalsPage({ searchParams }: { searchParams: { id?: string | string[] } }) {
  const id = typeof searchParams.id === 'string' ? searchParams.id : '';
  return (
    <>
      <SiteNav />
      <main className="mx-auto max-w-7xl px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
        <ApprovalBoard key={id} initialId={id} />
      </main>
    </>
  );
}
