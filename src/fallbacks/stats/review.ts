import type { ReportSource } from '@/components/dashboard/use-session-review';

export type Report = never;
export function useReportSource(_open: boolean): ReportSource<Report> | null { return null; }
