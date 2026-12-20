import type { TranscriptOptions, TranscriptTools } from '@/components/dashboard/session-transcript';
import type { Report } from './review';

export function useTranscriptTools(_props: TranscriptOptions<Report>): TranscriptTools { return {}; }
