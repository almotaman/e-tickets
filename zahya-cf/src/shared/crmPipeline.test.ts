import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCrmPipelineBucket,
  computeCrmPipelineCounts,
  type CrmPipelineInput,
} from './crmPipeline.ts';
import type { CrmLinkedBookingSummary } from './types.ts';

function makeBooking(overrides: Partial<CrmLinkedBookingSummary> = {}): CrmLinkedBookingSummary {
  return {
    id: 'bk_1',
    serviceSummary: 'Industrial',
    bookingDate: '2027-01-02',
    startTime: '11:00',
    endTime: '12:00',
    bookingStatus: 'confirmed',
    depositStatus: 'verified',
    totalPrice: 700,
    currency: 'EGP',
    qrToken: 'qr_1',
    ...overrides,
  };
}

test('classifyCrmPipelineBucket prioritizes needs_human into questions bucket', () => {
  const item: CrmPipelineInput = {
    queue: 'needs_human',
    categoryTag: 'question',
    linkedBooking: makeBooking({ bookingStatus: 'pending', depositStatus: 'pending_review' }),
  };
  assert.equal(classifyCrmPipelineBucket(item), 'questions');
});

test('classifyCrmPipelineBucket routes pending bookings and receipts into pending bucket', () => {
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'booked_resolved',
      categoryTag: 'booked',
      linkedBooking: makeBooking({ bookingStatus: 'pending', depositStatus: 'unpaid' }),
    }),
    'pending',
  );
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'bot_active',
      categoryTag: 'booking_flow',
      linkedBooking: makeBooking({ bookingStatus: 'confirmed', depositStatus: 'pending_review' }),
    }),
    'pending',
  );
});

test('classifyCrmPipelineBucket classifies confirmed, checked_in, completed, and resolved threads as booked', () => {
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'booked_resolved',
      categoryTag: 'booked',
      linkedBooking: makeBooking({ bookingStatus: 'confirmed' }),
    }),
    'booked',
  );
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'booked_resolved',
      categoryTag: 'booked',
      linkedBooking: makeBooking({ bookingStatus: 'checked_in' }),
    }),
    'booked',
  );
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'booked_resolved',
      categoryTag: 'booked',
      linkedBooking: makeBooking({ bookingStatus: 'completed' }),
    }),
    'booked',
  );
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'booked_resolved',
      categoryTag: 'booked',
      linkedBooking: null,
    }),
    'booked',
  );
});

test('classifyCrmPipelineBucket classifies cancelled bookings and cancel/reschedule flows as cancelled', () => {
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'booked_resolved',
      categoryTag: 'booked',
      linkedBooking: makeBooking({ bookingStatus: 'cancelled' }),
    }),
    'cancelled',
  );
  assert.equal(
    classifyCrmPipelineBucket({
      queue: 'bot_active',
      categoryTag: 'cancel_reschedule',
      linkedBooking: null,
    }),
    'cancelled',
  );
});

test('classifyCrmPipelineBucket keeps active automated chats in bot bucket and computes exact counts', () => {
  const list: CrmPipelineInput[] = [
    { queue: 'needs_human', categoryTag: 'complaint', linkedBooking: null },
    { queue: 'needs_human', categoryTag: 'question', linkedBooking: null },
    { queue: 'bot_active', categoryTag: 'booking_flow', linkedBooking: makeBooking({ bookingStatus: 'pending' }) },
    { queue: 'booked_resolved', categoryTag: 'booked', linkedBooking: makeBooking({ bookingStatus: 'confirmed' }) },
    { queue: 'bot_active', categoryTag: 'cancel_reschedule', linkedBooking: null },
    { queue: 'bot_active', categoryTag: 'booking_flow', linkedBooking: null },
  ];
  assert.equal(classifyCrmPipelineBucket(list[5]), 'bot');
  assert.deepEqual(computeCrmPipelineCounts(list), {
    questions: 2,
    pending: 1,
    booked: 1,
    cancelled: 1,
    bot: 1,
    all: 6,
  });
});
