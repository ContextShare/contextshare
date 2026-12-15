import { SiteNav } from '@/components/site-nav';
import { ApprovalContext } from '@/components/approvals/context';
import { approvalNotice } from '../../approval-access';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Latest message · Approvals · Personal Context Protocol',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default async function ApprovalContextPage({ params }: { params: { id: string } }) {
  const id = params.id.toLowerCase();
  const notice = await approvalNotice();
  return <>
    <SiteNav />
    <main className="mx-auto max-w-3xl px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
      {notice ?? <ApprovalContext key={id} id={id} />}
    </main>
  </>;
}
