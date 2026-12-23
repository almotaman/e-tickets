import type {
  Booking,
  PublicStaffMember,
  Service,
  StaffWorkloadStats,
  StorePermission,
  StoreRole,
} from './types.ts';

export const STORE_PERMISSIONS: ReadonlyArray<{
  id: StorePermission;
  label: string;
  description: string;
}> = [
  {
    id: 'view_schedule',
    label: 'View Schedule & QR Check-In',
    description: 'See upcoming appointments on the calendar and scan client check-in QR codes.',
  },
  {
    id: 'manage_bookings',
    label: 'Manage Bookings & Receipts',
    description: 'Confirm, complete, or cancel bookings, reassign staff, and approve/reject deposit receipts.',
  },
  {
    id: 'manage_services',
    label: 'Manage Services Menu',
    description: 'Add, edit, pause, or delete services and choose which staff members can perform them.',
  },
  {
    id: 'manage_portfolio',
    label: 'Manage Lookbook Photos',
    description: 'Upload lookbook photos and link click-to-book services.',
  },
  {
    id: 'manage_settings',
    label: 'Store Settings & AI Connect',
    description: 'Edit store hours, payment handles, deposit requirements, and Connect AI.',
  },
  {
    id: 'manage_team',
    label: 'Manage Team & Custom Roles',
    description: 'Invite team members via email, configure staff profiles, and create custom roles.',
  },
];

export const ALL_STORE_PERMISSIONS: StorePermission[] = STORE_PERMISSIONS.map((p) => p.id);

export const BUILTIN_STORE_ROLES: StoreRole[] = [
  {
    id: 'preset_staff',
    providerId: '',
    name: 'Staff / Specialist',
    permissions: ['view_schedule'],
    isStaffDefault: true,
    isBuiltin: true,
    createdAt: '',
  },
  {
    id: 'preset_reception',
    providerId: '',
    name: 'Receptionist',
    permissions: ['view_schedule', 'manage_bookings'],
    isStaffDefault: false,
    isBuiltin: true,
    createdAt: '',
  },
  {
    id: 'preset_manager',
    providerId: '',
    name: 'Manager',
    permissions: ['view_schedule', 'manage_bookings', 'manage_services', 'manage_portfolio', 'manage_settings'],
    isStaffDefault: false,
    isBuiltin: true,
    createdAt: '',
  },
];

export function sanitizePermissions(raw: unknown): StorePermission[] {
  if (!Array.isArray(raw)) return [];
  const validSet = new Set<string>(ALL_STORE_PERMISSIONS);
  const unique = new Set<StorePermission>();
  for (const item of raw) {
    const clean = String(item).trim();
    if (validSet.has(clean)) {
      unique.add(clean as StorePermission);
    }
  }
  return [...unique];
}

export function resolveBuiltinRole(roleId: string): StoreRole | undefined {
  return BUILTIN_STORE_ROLES.find((r) => r.id === roleId);
}

export function getEligibleStaffForServices(
  staffList: PublicStaffMember[],
  selectedServices: Array<Pick<Service, 'id' | 'staffIds'>>,
): PublicStaffMember[] {
  if (staffList.length === 0 || selectedServices.length === 0) return [];
  return staffList.filter((member) =>
    selectedServices.every((svc) => {
      const allowedIds = svc.staffIds;
      if (!allowedIds || allowedIds.length === 0) return true;
      return allowedIds.includes(member.id);
    }),
  );
}

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function isBlockingBooking(status: string): boolean {
  return status !== 'cancelled' && status !== 'completed';
}

export interface StaffCandidateInput {
  id: string;
  displayName: string;
  sortOrder?: number;
}

/**
 * Selects the optimal free staff member when a client chooses "Any available":
 * 1. Excludes any staff already overlapping [startTime, endTime + bufferMinutes).
 * 2. Balances daily workload (fewest booked minutes on that date first, then booking count).
 * 3. Breaks same-day ties with rolling 7-day workload fairness (so morning slots rotate fairly).
 * 4. Prefers minimizing fragmented dead gaps (closest back-to-back appointment within <= 60m) when workloads match.
 */
export function pickOptimalStaffMember(input: {
  eligibleStaff: StaffCandidateInput[];
  startTime: string;
  endTime: string;
  bufferMinutes: number;
  dayBookings: Array<Pick<Booking, 'startTime' | 'endTime' | 'bookingStatus' | 'staffMemberId'>>;
  rollingStats?: Record<string, StaffWorkloadStats>;
}): { id: string; displayName: string; reason: string } | null {
  const startMin = toMins(input.startTime);
  const endMin = toMins(input.endTime);
  const buffer = Math.max(0, Number(input.bufferMinutes) || 0);
  const bufferedEnd = endMin + buffer;

  const activeDayBookings = input.dayBookings.filter((b) => isBlockingBooking(b.bookingStatus));

  const freeStaff = input.eligibleStaff.filter((staff) => {
    return !activeDayBookings.some((b) => {
      if (b.staffMemberId !== staff.id) return false;
      const bStart = toMins(b.startTime);
      const bEnd = toMins(b.endTime) + buffer;
      return startMin < bEnd && bufferedEnd > bStart;
    });
  });

  if (freeStaff.length === 0) return null;

  const scored = freeStaff.map((staff) => {
    const mineToday = input.dayBookings.filter(
      (b) => b.bookingStatus !== 'cancelled' && b.staffMemberId === staff.id,
    );
    const dayCount = mineToday.length;
    const dayMinutes = mineToday.reduce(
      (sum, b) => sum + Math.max(15, toMins(b.endTime) - toMins(b.startTime)),
      0,
    );

    // Closest gap (0m = back-to-back, 9999 if no bookings nearby today)
    let closestGap = 9999;
    for (const b of mineToday) {
      const bStart = toMins(b.startTime);
      const bEnd = toMins(b.endTime);
      if (bEnd <= startMin) {
        closestGap = Math.min(closestGap, startMin - bEnd);
      } else if (endMin <= bStart) {
        closestGap = Math.min(closestGap, bStart - endMin);
      }
    }
    const compactPenalty = closestGap <= 60 ? closestGap : 9999;

    const weekStats = input.rollingStats?.[staff.id];
    const weekMinutes = weekStats?.weekMinutes ?? 0;
    const weekCount = weekStats?.weekBookings ?? 0;

    return {
      staff,
      dayMinutes,
      dayCount,
      weekMinutes,
      weekCount,
      compactPenalty,
    };
  });

  scored.sort((a, b) => {
    if (a.dayMinutes !== b.dayMinutes) return a.dayMinutes - b.dayMinutes;
    if (a.dayCount !== b.dayCount) return a.dayCount - b.dayCount;
    if (a.weekMinutes !== b.weekMinutes) return a.weekMinutes - b.weekMinutes;
    if (a.weekCount !== b.weekCount) return a.weekCount - b.weekCount;
    if (a.compactPenalty !== b.compactPenalty) return a.compactPenalty - b.compactPenalty;
    const orderDiff = (a.staff.sortOrder ?? 0) - (b.staff.sortOrder ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return a.staff.id.localeCompare(b.staff.id);
  });

  const best = scored[0];
  return {
    id: best.staff.id,
    displayName: best.staff.displayName,
    reason: `balanced_load:${best.dayMinutes}m_today/${best.weekCount}wk`,
  };
}
