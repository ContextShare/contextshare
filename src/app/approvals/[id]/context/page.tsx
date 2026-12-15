import { SiteNav } from '@/components/site-nav';
import { ApprovalContext } from '@/components/approvals/context';

export const metadata = {
  title: 'Latest message · Approvals · Personal Context Protocol',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function ApprovalContextPage({ params }: { params: { id: string } }) {
  const id = params.id.toLowerCase();
  return <>
    <SiteNav />
    <main className="mx-auto max-w-3xl px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
      <ApprovalContext key={id} id={id} />
    </main>
  </>;
}
