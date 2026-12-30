import type { CrmConversationItem } from './types.ts';

export type CrmPipelineBucket = 'questions' | 'pending' | 'booked' | 'cancelled' | 'bot';
export type CrmPipelineTab = CrmPipelineBucket | 'all';

export type CrmPipelineInput = Pick<CrmConversationItem, 'queue' | 'categoryTag' | 'linkedBooking'>;

export function classifyCrmPipelineBucket(item: CrmPipelineInput): CrmPipelineBucket {
  if (item.queue === 'needs_human') {
    return 'questions';
  }
  const bk = item.linkedBooking;
  if (bk && (bk.bookingStatus === 'pending' || bk.depositStatus === 'pending_review')) {
    return 'pending';
  }
  if ((bk && bk.bookingStatus === 'cancelled') || (!bk && item.categoryTag === 'cancel_reschedule')) {
    return 'cancelled';
  }
  if (
    (bk && (bk.bookingStatus === 'confirmed' || bk.bookingStatus === 'checked_in' || bk.bookingStatus === 'completed')) ||
    (!bk && (item.categoryTag === 'booked' || item.queue === 'booked_resolved'))
  ) {
    return 'booked';
  }
  return 'bot';
}

export interface CrmPipelineCounts {
  questions: number;
  pending: number;
  booked: number;
  cancelled: number;
  bot: number;
  all: number;
}

export function computeCrmPipelineCounts(items: ReadonlyArray<CrmPipelineInput>): CrmPipelineCounts {
  const counts: CrmPipelineCounts = {
    questions: 0,
    pending: 0,
    booked: 0,
    cancelled: 0,
    bot: 0,
    all: items.length,
  };
  for (const item of items) {
    counts[classifyCrmPipelineBucket(item)] += 1;
  }
  return counts;
}
