'use client';

import { PageFrame } from '@/components/page-frame';
import { TaskDetailView } from '@/components/tasks/detail/task-detail-view';

/** Standalone task detail page (the board also renders it in a side panel). */
export default function TaskDetailPage({ params }: { params: { id: string } }) {
  return (
    <PageFrame>
      <section className="px-4 py-8 sm:px-6">
        <TaskDetailView key={params.id} id={params.id} />
      </section>
    </PageFrame>
  );
}
