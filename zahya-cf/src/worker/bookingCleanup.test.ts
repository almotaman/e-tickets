import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCancelledRemaining,
  getCancelledCutoffIso,
  isCancelledExpired,
} from '../shared/bookingLifecycle.ts';
import { buildBookingWhatsAppMessage } from '../shared/whatsappMessage.ts';
import {
  cancelBookingRecord,
  purgeExpiredCancelledBookings,
  reactivateBookingRecord,
} from './bookingCleanup.ts';
import type { BookingRow } from './db.ts';

const NOW_MS = Date.parse('2026-12-21T00:00:00.000Z');
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function makeBookingRow(overrides: Partial<BookingRow> = {}): BookingRow {
  return {
    id: 'bk_cancel_test_1',
    provider_id: 'prv_1',
    clerk_user_id: 'user_client_1',
    client_email: 'client@example.com',
    service_id: 'svc_1',
    service_ids: 'svc_1',
    service_summary: 'Soft Glam Makeup',
    client_name: 'Nora',
    client_whatsapp: '201001234567',
    booking_date: '2026-12-25',
    start_time: '14:00',
    end_time: '15:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 1200,
    deposit_required: 300,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'verified',
    booking_status: 'confirmed',
    qr_token: 'qr_canceltesttoken123456',
    qr_status: 'active',
    notes: '',
    staff_member_id: '',
    staff_member_name: '',
    staff_assignment_mode: 'auto',
    cancelled_at: '',
    cancelled_by: '',
    cancellation_reason: '',
    created_at: '2026-12-20T12:00:00.000Z',
    ...overrides,
  };
}

test('48-hour cancellation retention helpers calculate expiry and countdown accurately', () => {
  const recent = new Date(NOW_MS - 12 * 60 * 60 * 1000).toISOString();
  const expired = new Date(NOW_MS - 49 * 60 * 60 * 1000).toISOString();

  assert.equal(isCancelledExpired(recent, NOW_MS), false);
  assert.equal(isCancelledExpired(expired, NOW_MS), true);
  assert.equal(formatCancelledRemaining(recent, NOW_MS), 'Deletes in 1d 12h');
  assert.equal(getCancelledCutoffIso(NOW_MS), '2026-12-19T00:00:00.000Z');
});

test('cancelBookingRecord saves feedback & timestamp; purgeExpiredCancelledBookings only deletes >48h rows', async () => {
  const rows = new Map<string, BookingRow>([
    ['bk_1', makeBookingRow({ id: 'bk_1' })],
    [
      'bk_old',
      makeBookingRow({
        id: 'bk_old',
        booking_status: 'cancelled',
        cancelled_at: new Date(NOW_MS - 2 * ONE_DAY_MS - 60_000).toISOString(),
        cancelled_by: 'client',
      }),
    ],
    [
      'bk_completed',
      makeBookingRow({
        id: 'bk_completed',
        booking_status: 'completed',
      }),
    ],
  ]);

  const mockDb = {
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes('FROM bookings WHERE id = ?')) {
                return (rows.get(String(params[0])) ?? null) as unknown as T;
              }
              return null as unknown as T;
            },
            async all<T>() {
              return { results: [] as T[] };
            },
            async run() {
              if (sql.includes("UPDATE bookings SET booking_status = 'cancelled'")) {
                const row = rows.get(String(params[3]));
                if (row) {
                  row.booking_status = 'cancelled';
                  row.cancelled_at = String(params[0]);
                  row.cancelled_by = String(params[1]);
                  row.cancellation_reason = String(params[2]);
                }
              }
              if (sql.startsWith('DELETE FROM bookings')) {
                const cutoff = String(params[params.length - 1]);
                let changes = 0;
                for (const [id, r] of rows.entries()) {
                  if (r.booking_status === 'cancelled' && r.cancelled_at && r.cancelled_at <= cutoff) {
                    rows.delete(id);
                    changes += 1;
                  }
                }
                return { success: true, meta: { changes } };
              }
              return { success: true, meta: { changes: 0 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const cancelled = await cancelBookingRecord(
    mockDb,
    rows.get('bk_1')!,
    'client',
    'Schedule changed',
    async () => {},
    NOW_MS,
  );
  assert.equal(cancelled.ok, true);
  if (cancelled.ok) {
    assert.equal(cancelled.booking.bookingStatus, 'cancelled');
    assert.equal(cancelled.booking.cancelledBy, 'client');
    assert.equal(cancelled.booking.cancellationReason, 'Schedule changed');
  }

  // Right after cancelling, purge deletes ONLY bk_old (>48h), keeping bk_1 (recent) and bk_completed
  const purged = await purgeExpiredCancelledBookings(mockDb, undefined, NOW_MS);
  assert.equal(purged, 1);
  assert.equal(rows.has('bk_old'), false);
  assert.equal(rows.has('bk_1'), true);
  assert.equal(rows.has('bk_completed'), true);

  // Completed booking cannot be cancelled
  const completedRes = await cancelBookingRecord(
    mockDb,
    rows.get('bk_completed')!,
    'client',
    'nope',
    async () => {},
    NOW_MS,
  );
  assert.equal(completedRes.ok, false);
});

test('reactivateBookingRecord restores booking if slot free and rejects if another client booked the slot', async () => {
  const cancelledRow = makeBookingRow({
    id: 'bk_react',
    booking_status: 'cancelled',
    deposit_status: 'verified',
    cancelled_at: new Date(NOW_MS - 3600_000).toISOString(),
    cancelled_by: 'client',
    cancellation_reason: 'Might still come',
  });

  let competingBookings: Array<{
    id: string;
    start_time: string;
    end_time: string;
    booking_status: string;
    staff_member_id: string;
  }> = [
    {
      id: 'bk_other',
      start_time: '14:00',
      end_time: '15:00',
      booking_status: 'confirmed',
      staff_member_id: '',
    },
  ];

  const mockDb = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async all<T>() {
              if (sql.includes("booking_status NOT IN ('cancelled', 'completed')")) {
                return { results: competingBookings as unknown as T[] };
              }
              return { results: [] as T[] };
            },
            async first<T>() {
              if (sql.includes('SELECT * FROM bookings WHERE id = ?')) {
                return cancelledRow as unknown as T;
              }
              return null as unknown as T;
            },
            async run() {
              if (sql.includes("UPDATE bookings SET booking_status = ?, qr_status = 'active'")) {
                cancelledRow.booking_status = 'confirmed';
                cancelledRow.cancelled_at = '';
                cancelledRow.cancelled_by = '';
                cancelledRow.cancellation_reason = '';
              }
              return { success: true };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  // Slot is occupied -> returns 409 conflict
  const conflict = await reactivateBookingRecord(mockDb, cancelledRow, async () => {}, NOW_MS);
  assert.equal(conflict.ok, false);
  if (!conflict.ok) assert.equal(conflict.status, 409);

  // Free slot -> restores booking cleanly to confirmed and clears cancellation fields
  competingBookings = [];
  const restored = await reactivateBookingRecord(mockDb, cancelledRow, async () => {}, NOW_MS);
  assert.equal(restored.ok, true);
  if (restored.ok) {
    assert.equal(restored.booking.bookingStatus, 'confirmed');
    assert.equal(restored.booking.cancelledAt, '');
    assert.equal(restored.booking.cancellationReason, '');
  }

  const msg = buildBookingWhatsAppMessage(
    {
      clientName: 'Nora',
      bookingDate: '2026-12-25',
      startTime: '14:00',
      endTime: '15:00',
      totalPrice: 1200,
      depositRequired: 300,
      currency: 'EGP',
      bookingStatus: 'cancelled',
      depositStatus: 'unpaid',
      locationMode: 'studio',
      clientAddress: '',
    },
    'Soft Glam Makeup',
    {
      name: 'Saha Studio',
      studioAddress: 'Cairo',
      instapayHandle: '',
      vodafoneCashNumber: '',
      bankakAccount: '',
      currencyMode: 'EGP',
    },
    'providerToClient',
  );
  assert.match(msg, /reactivate it/i);
});
