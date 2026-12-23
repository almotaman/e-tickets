import {
  getCancelledCutoffIso,
  isCancelledExpired,
} from '../shared/bookingLifecycle.ts';
import { getEligibleStaffForServices, pickOptimalStaffMember } from '../shared/staffAllocation.ts';
import type { Booking } from '../shared/types.ts';
import { mapBookingRow, mapServiceRow, type BookingRow, type ServiceRow } from './db.ts';
import { computeStaffWorkloads, loadPublicStaffForProvider } from './teamAdmin.ts';

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Permanently deletes cancelled bookings once their 48-hour (2-day) admin recovery
 * window expires. Historical pre-feature rows with empty cancelled_at are untouched.
 */
export async function purgeExpiredCancelledBookings(
  db: D1Database,
  providerId?: string,
  nowMs: number = Date.now(),
): Promise<number> {
  const cutoffIso = getCancelledCutoffIso(nowMs);
  const res = providerId
    ? await db
        .prepare(
          "DELETE FROM bookings WHERE provider_id = ? AND booking_status = 'cancelled' AND cancelled_at != '' AND cancelled_at <= ?",
        )
        .bind(providerId, cutoffIso)
        .run()
    : await db
        .prepare(
          "DELETE FROM bookings WHERE booking_status = 'cancelled' AND cancelled_at != '' AND cancelled_at <= ?",
        )
        .bind(cutoffIso)
        .run();
  return Number(res.meta?.changes ?? 0);
}

export async function cancelBookingRecord(
  db: D1Database,
  existing: BookingRow,
  actor: 'client' | 'admin',
  rawReason: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  nowMs: number = Date.now(),
): Promise<
  | { ok: true; booking: Booking; alreadyCancelled: boolean }
  | { ok: false; status: number; error: string }
> {
  if (existing.booking_status === 'completed') {
    return { ok: false, status: 409, error: 'Completed appointments cannot be cancelled.' };
  }

  const cleanReason = String(rawReason ?? '').trim().slice(0, 400);
  if (existing.booking_status === 'cancelled') {
    if (cleanReason && !existing.cancellation_reason) {
      await db
        .prepare('UPDATE bookings SET cancellation_reason = ? WHERE id = ? AND provider_id = ?')
        .bind(cleanReason, existing.id, existing.provider_id)
        .run();
      await bumpSyncVersion(db, existing.provider_id);
      const refreshed = await db
        .prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
        .bind(existing.id)
        .first<BookingRow>();
      return {
        ok: true,
        booking: mapBookingRow(refreshed ?? existing),
        alreadyCancelled: true,
      };
    }
    return { ok: true, booking: mapBookingRow(existing), alreadyCancelled: true };
  }

  const cancelledAt = existing.cancelled_at || new Date(nowMs).toISOString();
  await db
    .prepare(
      "UPDATE bookings SET booking_status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancellation_reason = ? WHERE id = ? AND provider_id = ?",
    )
    .bind(cancelledAt, actor, cleanReason, existing.id, existing.provider_id)
    .run();

  await bumpSyncVersion(db, existing.provider_id);
  const updated = await db
    .prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
    .bind(existing.id)
    .first<BookingRow>();
  return {
    ok: true,
    booking: mapBookingRow(updated ?? { ...existing, booking_status: 'cancelled', cancelled_at: cancelledAt, cancelled_by: actor, cancellation_reason: cleanReason }),
    alreadyCancelled: false,
  };
}

export async function reactivateBookingRecord(
  db: D1Database,
  existing: BookingRow,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
  nowMs: number = Date.now(),
): Promise<
  | { ok: true; booking: Booking }
  | { ok: false; status: number; error: string }
> {
  if (existing.booking_status !== 'cancelled') {
    return { ok: false, status: 409, error: 'Only cancelled bookings can be reactivated.' };
  }

  if (isCancelledExpired(existing.cancelled_at, nowMs)) {
    await db
      .prepare('DELETE FROM bookings WHERE id = ? AND provider_id = ?')
      .bind(existing.id, existing.provider_id)
      .run();
    await bumpSyncVersion(db, existing.provider_id);
    return {
      ok: false,
      status: 410,
      error: 'This cancelled booking exceeded the 2-day retention window and has been removed.',
    };
  }

  const dayBookingsRes = await db
    .prepare(
      "SELECT id, start_time, end_time, booking_status, staff_member_id FROM bookings WHERE provider_id = ? AND booking_date = ? AND booking_status NOT IN ('cancelled', 'completed') AND id != ?",
    )
    .bind(existing.provider_id, existing.booking_date, existing.id)
    .all<Pick<BookingRow, 'id' | 'start_time' | 'end_time' | 'booking_status' | 'staff_member_id'>>();
  const activeOnDay = dayBookingsRes.results ?? [];

  const svcIds = (existing.service_ids || existing.service_id || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let bufferMinutes = 0;
  let selectedServices: Array<{ id: string; staffIds: string[] }> = [];
  if (svcIds.length > 0) {
    const svcRes = await db
      .prepare('SELECT * FROM services WHERE provider_id = ?')
      .bind(existing.provider_id)
      .all<ServiceRow>();
    const allSvcs = (svcRes.results ?? []).map(mapServiceRow);
    const matched = allSvcs.filter((s) => svcIds.includes(s.id));
    selectedServices = matched.map((s) => ({ id: s.id, staffIds: s.staffIds }));
    for (const s of matched) {
      if (s.bufferMinutes > bufferMinutes) bufferMinutes = s.bufferMinutes;
    }
  }

  const reqStart = toMins(existing.start_time);
  const reqEnd = toMins(existing.end_time) + bufferMinutes;
  const overlaps = (b: { start_time: string; end_time: string }) => {
    const bStart = toMins(b.start_time);
    const bEnd = toMins(b.end_time) + bufferMinutes;
    return reqStart < bEnd && reqEnd > bStart;
  };

  const activeStaff = await loadPublicStaffForProvider(db, existing.provider_id);
  let nextStaffId = existing.staff_member_id || '';
  let nextStaffName = existing.staff_member_name || '';

  if (activeStaff.length > 0) {
    const eligibleStaff =
      selectedServices.length > 0 ? getEligibleStaffForServices(activeStaff, selectedServices) : activeStaff;
    const assignedStillEligible = nextStaffId && eligibleStaff.some((m) => m.id === nextStaffId);
    const assignedBusy = nextStaffId
      ? activeOnDay.some((b) => b.staff_member_id === nextStaffId && overlaps(b))
      : false;

    if (!assignedStillEligible || assignedBusy) {
      const canReassignAuto =
        existing.staff_assignment_mode !== 'preferred' || !nextStaffId || !assignedStillEligible;
      if (!canReassignAuto) {
        return {
          ok: false,
          status: 409,
          error: `${nextStaffName || 'This specialist'} is already booked in that time slot. Contact the client to pick a new time.`,
        };
      }
      const rollingRes = await db
        .prepare(
          'SELECT staff_member_id, booking_date, start_time, end_time, booking_status FROM bookings WHERE provider_id = ? AND booking_date = ?',
        )
        .bind(existing.provider_id, existing.booking_date)
        .all<Pick<BookingRow, 'staff_member_id' | 'booking_date' | 'start_time' | 'end_time' | 'booking_status'>>();
      const picked = pickOptimalStaffMember({
        eligibleStaff,
        startTime: existing.start_time,
        endTime: existing.end_time,
        bufferMinutes,
        dayBookings: activeOnDay.map((b) => ({
          startTime: b.start_time,
          endTime: b.end_time,
          bookingStatus: b.booking_status as Booking['bookingStatus'],
          staffMemberId: b.staff_member_id || '',
        })),
        rollingStats: computeStaffWorkloads(rollingRes.results ?? [], existing.booking_date),
      });
      if (!picked) {
        return {
          ok: false,
          status: 409,
          error: 'No specialist is free during that time slot anymore. Contact the client to pick a new time.',
        };
      }
      nextStaffId = picked.id;
      nextStaffName = picked.displayName;
    }
  } else {
    nextStaffId = '';
    nextStaffName = '';
    if (activeOnDay.some(overlaps)) {
      return {
        ok: false,
        status: 409,
        error: 'That time slot is already taken by another booking. Contact the client to pick a new time.',
      };
    }
  }

  const restoredStatus = existing.deposit_status === 'verified' ? 'confirmed' : 'pending';
  await db
    .prepare(
      "UPDATE bookings SET booking_status = ?, qr_status = 'active', cancelled_at = '', cancelled_by = '', cancellation_reason = '', staff_member_id = ?, staff_member_name = ? WHERE id = ? AND provider_id = ?",
    )
    .bind(restoredStatus, nextStaffId, nextStaffName, existing.id, existing.provider_id)
    .run();

  await bumpSyncVersion(db, existing.provider_id);
  const updated = await db
    .prepare('SELECT * FROM bookings WHERE id = ? LIMIT 1')
    .bind(existing.id)
    .first<BookingRow>();
  return {
    ok: true,
    booking: mapBookingRow(updated ?? existing),
  };
}
