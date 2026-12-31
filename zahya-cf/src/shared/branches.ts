import type { Booking, Provider, StoreBranch } from './types.ts';

export const MAX_STORE_BRANCHES = 50;

const VALID_WEEKDAYS = [
  'Saturday',
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
] as const;

const WEEKDAY_MAP = new Map<string, string>(
  VALID_WEEKDAYS.flatMap((day) => [
    [day.toLowerCase(), day],
    [day.slice(0, 3).toLowerCase(), day],
  ]),
);

function normalizeBranchSlugId(rawId: unknown, name: string, index: number, used: Set<string>): string {
  const explicit = typeof rawId === 'string' ? rawId.trim() : '';
  let candidate =
    /^br_[a-zA-Z0-9_-]{1,48}$/.test(explicit)
      ? explicit
      : `br_${
          name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 24) || 'branch'
        }_${index + 1}`;
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (used.has(`${candidate}_${suffix}`)) suffix += 1;
  candidate = `${candidate}_${suffix}`;
  used.add(candidate);
  return candidate;
}

function sanitizeMapsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 500);
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

function sanitizeWorkingDaysOverride(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    const normalized = WEEKDAY_MAP.get(String(item ?? '').trim().toLowerCase());
    if (normalized && !out.includes(normalized)) {
      out.push(normalized);
    }
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeStoreBranchesInput(raw: unknown): StoreBranch[] {
  if (!Array.isArray(raw)) return [];
  const out: StoreBranch[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < raw.length && out.length < MAX_STORE_BRANCHES; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = String(rec.name ?? '').trim().slice(0, 80);
    if (!name) continue;

    const id = normalizeBranchSlugId(rec.id, name, out.length, usedIds);
    const address = String(rec.address ?? '').trim().slice(0, 200);
    const mapsUrl = sanitizeMapsUrl(rec.mapsUrl);
    const phone = String(rec.phone ?? '').trim().slice(0, 32);
    const isActive = rec.isActive === false ? false : true;

    const hasOpen = rec.openHour !== undefined && rec.openHour !== null && rec.openHour !== '';
    const hasClose = rec.closeHour !== undefined && rec.closeHour !== null && rec.closeHour !== '';
    let openHour: number | null | undefined;
    let closeHour: number | null | undefined;
    if (hasOpen && hasClose) {
      const parsedOpen = Math.max(0, Math.min(22, Math.round(Number(rec.openHour))));
      const parsedClose = Math.max(parsedOpen + 1, Math.min(24, Math.round(Number(rec.closeHour))));
      if (Number.isFinite(parsedOpen) && Number.isFinite(parsedClose)) {
        openHour = parsedOpen;
        closeHour = parsedClose;
      }
    }

    const workingDays = sanitizeWorkingDaysOverride(rec.workingDays);

    out.push({
      id,
      name,
      address,
      mapsUrl,
      phone,
      ...(openHour !== undefined ? { openHour } : {}),
      ...(closeHour !== undefined ? { closeHour } : {}),
      ...(workingDays ? { workingDays } : {}),
      isActive,
      sortOrder: out.length,
    });
  }

  return out;
}

export function parseStoreBranchesJson(raw: string | null | undefined): StoreBranch[] {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('[')) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return sanitizeStoreBranchesInput(parsed);
  } catch {
    return [];
  }
}

export function normalizeBranchIdList(
  raw: unknown,
  allowedBranchIds?: ReadonlySet<string>,
): string[] {
  let list: string[] = [];
  if (Array.isArray(raw)) {
    list = raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          list = parsed.map((v) => String(v ?? '').trim()).filter(Boolean);
        }
      } catch {
        list = [];
      }
    } else if (trimmed) {
      list = trimmed
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    }
  }
  const unique = [...new Set(list)].slice(0, MAX_STORE_BRANCHES);
  if (!allowedBranchIds) return unique;
  return unique.filter((id) => allowedBranchIds.has(id));
}

export function getActiveBranches(
  provider: Pick<Provider, 'branches'> | null | undefined,
): StoreBranch[] {
  const list = provider?.branches;
  if (!Array.isArray(list) || list.length === 0) return [];
  return [...list]
    .filter((b) => b && b.isActive !== false && Boolean(b.id) && Boolean(b.name?.trim()))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export function isItemAvailableAtBranch(
  item: { branchIds?: string[] },
  branchId: string,
): boolean {
  if (!branchId) return true;
  const ids = item.branchIds;
  if (!Array.isArray(ids) || ids.length === 0) return true;
  return ids.includes(branchId);
}

export function getEligibleBranchesForServices(
  activeBranches: readonly StoreBranch[],
  services: ReadonlyArray<{ branchIds?: string[] }>,
): StoreBranch[] {
  if (activeBranches.length === 0) return [];
  if (services.length === 0) return [...activeBranches];
  return activeBranches.filter((branch) =>
    services.every((svc) => isItemAvailableAtBranch(svc, branch.id)),
  );
}

export function getEligibleStaffForBranch<T extends { branchIds?: string[] }>(
  staff: readonly T[],
  branchId: string,
): T[] {
  if (!branchId) return [...staff];
  return staff.filter((member) => isItemAvailableAtBranch(member, branchId));
}

export function resolveBranchSchedule(
  provider: Pick<Provider, 'openHour' | 'closeHour' | 'workingDays'>,
  branch?: StoreBranch | null,
): { openHour: number; closeHour: number; workingDays: string[] } {
  const hasHoursOverride =
    branch &&
    typeof branch.openHour === 'number' &&
    typeof branch.closeHour === 'number' &&
    branch.closeHour > branch.openHour;
  const openHour = hasHoursOverride ? branch.openHour! : provider.openHour;
  const closeHour = hasHoursOverride ? branch.closeHour! : provider.closeHour;
  const workingDays =
    branch && Array.isArray(branch.workingDays) && branch.workingDays.length > 0
      ? branch.workingDays
      : provider.workingDays;
  return { openHour, closeHour, workingDays };
}

export function filterBookingsForBranchAvailability<
  T extends {
    branchId?: string;
    branch_id?: string;
    staffMemberId?: string;
    staff_member_id?: string;
  },
>(
  bookings: readonly T[],
  branchId: string,
  activeBranches: readonly StoreBranch[],
): T[] {
  if (activeBranches.length <= 1 || !branchId) return [...bookings];
  const primaryBranchId = activeBranches[0]?.id || '';
  return bookings.filter((b) => {
    const bBranchId = (b.branchId ?? b.branch_id ?? '').trim();
    if (bBranchId === branchId) return true;
    if (!bBranchId && primaryBranchId && primaryBranchId === branchId) return true;
    const assignedStaff = (b.staffMemberId ?? b.staff_member_id ?? '').trim();
    // Named specialists are personally busy across branches if already booked at that time.
    return Boolean(assignedStaff);
  });
}

export function normalizeExternalHttpUrl(raw: string | null | undefined): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (
    /^(?:www\.|maps\.app\.goo\.gl\/|goo\.gl\/maps\/|maps\.google\.[a-z.]+|google\.[a-z.]+\/maps)/i.test(
      trimmed,
    )
  ) {
    return `https://${trimmed}`;
  }
  return '';
}

export function resolveBookingGoogleMapsInfo(
  booking: {
    locationMode?: string | null;
    location_mode?: string | null;
    branchId?: string | null;
    branch_id?: string | null;
    branchName?: string | null;
    branch_name?: string | null;
    branchAddress?: string | null;
    branch_address?: string | null;
  },
  provider:
    | {
        studioAddress?: string | null;
        studio_address?: string | null;
        studioMapsUrl?: string | null;
        studio_maps_url?: string | null;
        branches?: readonly StoreBranch[] | null;
        branches_json?: string | null;
      }
    | null
    | undefined,
): { mapsUrl: string; locationLabel: string } {
  const locMode = String(booking.locationMode ?? booking.location_mode ?? 'studio')
    .trim()
    .toLowerCase();
  if (locMode === 'home') {
    return { mapsUrl: '', locationLabel: '' };
  }

  const branches: readonly StoreBranch[] =
    provider?.branches && Array.isArray(provider.branches)
      ? provider.branches
      : provider?.branches_json
        ? parseStoreBranchesJson(provider.branches_json)
        : [];
  const branchId = String(booking.branchId ?? booking.branch_id ?? '').trim();
  const branchNameRaw = String(booking.branchName ?? booking.branch_name ?? '').trim();
  const matchedBranch = branchId
    ? branches.find((b) => b.id === branchId)
    : branchNameRaw
      ? branches.find((b) => b.name.trim().toLowerCase() === branchNameRaw.toLowerCase())
      : branches.length === 1
        ? branches[0]
        : undefined;

  const branchMapsUrl = normalizeExternalHttpUrl(matchedBranch?.mapsUrl);
  const storeMapsUrl = normalizeExternalHttpUrl(
    provider?.studioMapsUrl ?? provider?.studio_maps_url,
  );
  const activeBranchCount = branches.filter((b) => b.isActive !== false).length;
  const mapsUrl =
    branchMapsUrl || (!matchedBranch || activeBranchCount <= 1 ? storeMapsUrl : '');

  const branchName = (branchNameRaw || matchedBranch?.name || '').trim();
  const address = String(
    booking.branchAddress ??
      booking.branch_address ??
      matchedBranch?.address ??
      provider?.studioAddress ??
      provider?.studio_address ??
      '',
  ).trim();
  const locationLabel = branchName
    ? address
      ? `${branchName} — ${address}`
      : branchName
    : address;

  return { mapsUrl, locationLabel };
}

export function resolveBookingLocationDisplay(
  booking: Pick<
    Booking,
    'locationMode' | 'clientAddress' | 'branchId' | 'branchName' | 'branchAddress'
  >,
  provider?: Pick<Provider, 'studioAddress' | 'studioMapsUrl' | 'branches'> | null,
): {
  mode: 'home' | 'studio';
  branchName: string;
  address: string;
  mapsUrl: string;
  fullLabel: string;
} {
  if (booking.locationMode === 'home') {
    const address = (booking.clientAddress || '').trim();
    return {
      mode: 'home',
      branchName: '',
      address,
      mapsUrl: '',
      fullLabel: address ? `Home: ${address}` : 'Home visit',
    };
  }

  const matchedBranch = booking.branchId
    ? provider?.branches?.find((b) => b.id === booking.branchId)
    : undefined;
  const branchName = (booking.branchName || matchedBranch?.name || '').trim();
  const address = (
    booking.branchAddress ||
    matchedBranch?.address ||
    provider?.studioAddress ||
    ''
  ).trim();
  const { mapsUrl } = resolveBookingGoogleMapsInfo(booking, provider);
  const fullLabel = branchName
    ? address
      ? `${branchName} — ${address}`
      : branchName
    : address || 'At studio';

  return {
    mode: 'studio',
    branchName,
    address,
    mapsUrl,
    fullLabel,
  };
}
