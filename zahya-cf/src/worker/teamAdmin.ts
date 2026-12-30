import { normalizeBranchIdList } from '../shared/branches.ts';
import { BUILTIN_STORE_ROLES, sanitizePermissions } from '../shared/staffAllocation.ts';
import type {
  PublicStaffMember,
  StaffWorkloadStats,
  StoreRole,
  StoreTeamMember,
} from '../shared/types.ts';
import {
  mapPublicStaffMember,
  mapStoreRoleRow,
  mapStoreTeamRow,
  type BookingRow,
  type ProviderRow,
  type StoreRoleRow,
  type StoreTeamRow,
} from './db.ts';
import { verifyClerkRequest } from './clerkAuth.ts';
import { isValidImageUrlInput } from './media.ts';

export function createInviteToken(): string {
  return `inv_${crypto.randomUUID().replace(/-/g, '')}`;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const parsed = (await request.json().catch(() => null)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

function toMins(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export async function loadStoreRolesMap(
  db: D1Database,
  providerId: string,
): Promise<{ customRoles: StoreRole[]; roleMap: Map<string, StoreRole> }> {
  const res = await db
    .prepare('SELECT * FROM store_roles WHERE provider_id = ? ORDER BY created_at ASC')
    .bind(providerId)
    .all<StoreRoleRow>();
  const customRoles = (res.results ?? []).map(mapStoreRoleRow);
  const roleMap = new Map<string, StoreRole>();
  for (const r of BUILTIN_STORE_ROLES) {
    roleMap.set(r.id, { ...r, providerId });
  }
  for (const r of customRoles) {
    roleMap.set(r.id, r);
  }
  return { customRoles, roleMap };
}

export async function loadPublicStaffForProvider(
  db: D1Database,
  providerId: string,
): Promise<PublicStaffMember[]> {
  const [{ roleMap }, teamRes] = await Promise.all([
    loadStoreRolesMap(db, providerId),
    db
      .prepare(
        'SELECT * FROM store_team WHERE provider_id = ? AND is_active = 1 AND is_staff = 1 ORDER BY sort_order ASC, created_at ASC',
      )
      .bind(providerId)
      .all<StoreTeamRow>(),
  ]);
  return (teamRes.results ?? []).map((row) => mapPublicStaffMember(row, roleMap));
}

export function computeStaffWorkloads(
  bookings: Array<Pick<BookingRow, 'staff_member_id' | 'booking_date' | 'start_time' | 'end_time' | 'booking_status'>>,
  referenceDateYmd: string,
): Record<string, StaffWorkloadStats> {
  const weekMinDate = addDaysYmd(referenceDateYmd, -3);
  const weekMaxDate = addDaysYmd(referenceDateYmd, 3);
  const map: Record<string, StaffWorkloadStats> = {};

  for (const b of bookings) {
    const sid = b.staff_member_id || '';
    if (!sid || b.booking_status === 'cancelled') continue;
    const mins = Math.max(15, toMins(b.end_time) - toMins(b.start_time));
    const entry = map[sid] ?? {
      todayBookings: 0,
      todayMinutes: 0,
      weekBookings: 0,
      weekMinutes: 0,
    };

    if (b.booking_date === referenceDateYmd) {
      entry.todayBookings += 1;
      entry.todayMinutes += mins;
    }
    if (b.booking_date >= weekMinDate && b.booking_date <= weekMaxDate) {
      entry.weekBookings += 1;
      entry.weekMinutes += mins;
    }
    map[sid] = entry;
  }

  return map;
}

export async function loadTeamDashboardData(
  db: D1Database,
  providerId: string,
  bookings: BookingRow[],
  todayYmd: string,
): Promise<{ roles: StoreRole[]; team: StoreTeamMember[] }> {
  const [{ customRoles, roleMap }, teamRes] = await Promise.all([
    loadStoreRolesMap(db, providerId),
    db
      .prepare('SELECT * FROM store_team WHERE provider_id = ? ORDER BY sort_order ASC, created_at ASC')
      .bind(providerId)
      .all<StoreTeamRow>(),
  ]);
  const workloads = computeStaffWorkloads(bookings, todayYmd);
  const team = (teamRes.results ?? []).map((row) => ({
    ...mapStoreTeamRow(row, roleMap),
    workload: workloads[row.id] ?? {
      todayBookings: 0,
      todayMinutes: 0,
      weekBookings: 0,
      weekMinutes: 0,
    },
  }));
  const roles = [
    ...BUILTIN_STORE_ROLES.map((r) => ({ ...r, providerId })),
    ...customRoles,
  ];
  return { roles, team };
}

export async function handleAdminTeamAndRolesRoutes(
  request: Request,
  db: D1Database,
  providerId: string,
  ownerEmail: string,
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
): Promise<Response | null> {
  // Custom Roles CRUD
  if (path === '/api/admin/roles' && method === 'POST') {
    const body = await readBody(request);
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 50) {
      return json({ error: 'Enter a role name (1–50 characters).' }, 400);
    }
    const permissions = sanitizePermissions(body.permissions);
    const isStaffDefault = body.isStaffDefault ? 1 : 0;
    const id = `role_${crypto.randomUUID().replace(/-/g, '')}`;
    const createdAt = new Date().toISOString();

    await db
      .prepare(
        'INSERT INTO store_roles (id, provider_id, name, permissions, is_staff_default, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(id, providerId, name, JSON.stringify(permissions), isStaffDefault, createdAt)
      .run();
    await bumpSyncVersion(db, providerId);

    const created = await db.prepare('SELECT * FROM store_roles WHERE id = ? LIMIT 1').bind(id).first<StoreRoleRow>();
    return json({ role: created ? mapStoreRoleRow(created) : null }, 201);
  }

  const roleMatch = /^\/api\/admin\/roles\/([A-Za-z0-9_-]{4,64})$/.exec(path);
  if (roleMatch) {
    const existing = await db
      .prepare('SELECT * FROM store_roles WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(roleMatch[1], providerId)
      .first<StoreRoleRow>();
    if (!existing) return json({ error: 'Custom role not found.' }, 404);

    if (method === 'PATCH') {
      const body = await readBody(request);
      const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 50) : existing.name;
      const permissions =
        body.permissions !== undefined
          ? sanitizePermissions(body.permissions)
          : sanitizePermissions(JSON.parse(existing.permissions || '[]'));
      const isStaffDefault =
        body.isStaffDefault !== undefined ? (body.isStaffDefault ? 1 : 0) : existing.is_staff_default;

      await db
        .prepare('UPDATE store_roles SET name = ?, permissions = ?, is_staff_default = ? WHERE id = ? AND provider_id = ?')
        .bind(name, JSON.stringify(permissions), isStaffDefault, existing.id, providerId)
        .run();

      await db
        .prepare('UPDATE store_team SET role_name = ?, permissions = ? WHERE role_id = ? AND provider_id = ?')
        .bind(name, JSON.stringify(permissions), existing.id, providerId)
        .run();

      await bumpSyncVersion(db, providerId);
      const updated = await db.prepare('SELECT * FROM store_roles WHERE id = ? LIMIT 1').bind(existing.id).first<StoreRoleRow>();
      return json({ role: updated ? mapStoreRoleRow(updated) : null });
    }

    if (method === 'DELETE') {
      const staffFallback = BUILTIN_STORE_ROLES[0];
      await db
        .prepare('UPDATE store_team SET role_id = ?, role_name = ?, permissions = ? WHERE role_id = ? AND provider_id = ?')
        .bind(
          staffFallback.id,
          staffFallback.name,
          JSON.stringify(staffFallback.permissions),
          existing.id,
          providerId,
        )
        .run();
      await db.prepare('DELETE FROM store_roles WHERE id = ? AND provider_id = ?').bind(existing.id, providerId).run();
      await bumpSyncVersion(db, providerId);
      return json({ deleted: true, id: existing.id });
    }
  }

  // Team Members CRUD
  if (path === '/api/admin/team' && method === 'POST') {
    const body = await readBody(request);
    const displayName = String(body.displayName ?? '').trim();
    if (!displayName || displayName.length > 80) {
      return json({ error: 'Enter a name for this team member (1–80 characters).' }, 400);
    }

    const email = String(body.email ?? '').trim().toLowerCase();
    if (email) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
        return json({ error: 'Enter a valid email address (or leave blank for booking-only staff).' }, 400);
      }
      if (email === ownerEmail.toLowerCase()) {
        return json(
          { error: 'Your owner email already has full access. Leave email blank if adding yourself as a bookable specialist.' },
          409,
        );
      }
      const dup = await db
        .prepare('SELECT id FROM store_team WHERE provider_id = ? AND LOWER(email) = ? LIMIT 1')
        .bind(providerId, email)
        .first<{ id: string }>();
      if (dup) {
        return json({ error: 'A team member with this email already exists in your store.' }, 409);
      }
    }

    const { roleMap } = await loadStoreRolesMap(db, providerId);
    const requestedRoleId = String(body.roleId ?? 'preset_staff').trim() || 'preset_staff';
    const pickedRole = roleMap.get(requestedRoleId);
    if (!pickedRole) {
      return json({ error: 'Selected role does not exist.' }, 400);
    }

    const isStaff = body.isStaff !== undefined ? (body.isStaff ? 1 : 0) : pickedRole.isStaffDefault ? 1 : 0;
    const isActive = body.isActive === false ? 0 : 1;
    const specialty = String(body.specialty ?? '').trim().slice(0, 80);
    const avatarUrl =
      typeof body.avatarUrl === 'string' && isValidImageUrlInput(body.avatarUrl) ? body.avatarUrl.trim() : '';
    const branchIds = normalizeBranchIdList(body.branchIds);

    const countRow = await db
      .prepare('SELECT COUNT(*) AS cnt FROM store_team WHERE provider_id = ?')
      .bind(providerId)
      .first<{ cnt: number }>();
    const sortOrder = Number(countRow?.cnt ?? 0);

    const id = `tm_${crypto.randomUUID().replace(/-/g, '')}`;
    const inviteToken = createInviteToken();
    const createdAt = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO store_team (
          id, provider_id, clerk_user_id, email, display_name,
          role_id, role_name, permissions, specialty, avatar_url,
          is_staff, service_ids, branch_ids, is_active, sort_order, created_at, joined_at, invite_token
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, '', ?)`,
      )
      .bind(
        id,
        providerId,
        email,
        displayName,
        pickedRole.id,
        pickedRole.name,
        JSON.stringify(pickedRole.permissions),
        specialty,
        avatarUrl,
        isStaff,
        JSON.stringify(branchIds),
        isActive,
        sortOrder,
        createdAt,
        inviteToken,
      )
      .run();

    await bumpSyncVersion(db, providerId);
    const created = await db.prepare('SELECT * FROM store_team WHERE id = ? LIMIT 1').bind(id).first<StoreTeamRow>();
    return json({ member: created ? mapStoreTeamRow(created, roleMap) : null }, 201);
  }

  const memberMatch = /^\/api\/admin\/team\/([A-Za-z0-9_-]{4,64})$/.exec(path);
  if (memberMatch) {
    const existing = await db
      .prepare('SELECT * FROM store_team WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(memberMatch[1], providerId)
      .first<StoreTeamRow>();
    if (!existing) return json({ error: 'Team member not found.' }, 404);

    if (method === 'PATCH') {
      const body = await readBody(request);
      const displayName =
        typeof body.displayName === 'string' && body.displayName.trim()
          ? body.displayName.trim().slice(0, 80)
          : existing.display_name;

      let email = existing.email;
      let clerkUserId = existing.clerk_user_id;
      let joinedAt = existing.joined_at;
      let inviteToken = existing.invite_token || '';
      if (body.email !== undefined) {
        const nextEmail = String(body.email ?? '').trim().toLowerCase();
        if (nextEmail) {
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail) || nextEmail.length > 120) {
            return json({ error: 'Enter a valid email address (or leave blank).' }, 400);
          }
          if (nextEmail === ownerEmail.toLowerCase()) {
            return json({ error: 'Your owner email already has full access.' }, 409);
          }
          const dup = await db
            .prepare('SELECT id FROM store_team WHERE provider_id = ? AND LOWER(email) = ? AND id != ? LIMIT 1')
            .bind(providerId, nextEmail, existing.id)
            .first<{ id: string }>();
          if (dup) return json({ error: 'Another team member already uses this email.' }, 409);
        }
        if (nextEmail !== existing.email.toLowerCase()) {
          clerkUserId = null;
          joinedAt = '';
          inviteToken = createInviteToken();
        }
        email = nextEmail;
      } else if (!clerkUserId && !inviteToken) {
        inviteToken = createInviteToken();
      }

      const { roleMap } = await loadStoreRolesMap(db, providerId);
      let roleId = existing.role_id;
      let roleName = existing.role_name;
      let permissionsJson = existing.permissions;
      if (typeof body.roleId === 'string' && body.roleId.trim()) {
        const pickedRole = roleMap.get(body.roleId.trim());
        if (!pickedRole) return json({ error: 'Selected role does not exist.' }, 400);
        roleId = pickedRole.id;
        roleName = pickedRole.name;
        permissionsJson = JSON.stringify(pickedRole.permissions);
      }

      const isStaff = body.isStaff !== undefined ? (body.isStaff ? 1 : 0) : existing.is_staff;
      const isActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
      const specialty =
        typeof body.specialty === 'string' ? body.specialty.trim().slice(0, 80) : existing.specialty;
      const avatarUrl =
        typeof body.avatarUrl === 'string'
          ? body.avatarUrl.trim() === ''
            ? ''
            : isValidImageUrlInput(body.avatarUrl)
              ? body.avatarUrl.trim()
              : existing.avatar_url
          : existing.avatar_url;

      const branchIdsJson =
        body.branchIds !== undefined
          ? JSON.stringify(normalizeBranchIdList(body.branchIds))
          : existing.branch_ids || '[]';

      await db
        .prepare(
          `UPDATE store_team SET
            clerk_user_id = ?, email = ?, display_name = ?,
            role_id = ?, role_name = ?, permissions = ?,
            specialty = ?, avatar_url = ?, is_staff = ?, branch_ids = ?, is_active = ?, joined_at = ?, invite_token = ?
           WHERE id = ? AND provider_id = ?`,
        )
        .bind(
          clerkUserId,
          email,
          displayName,
          roleId,
          roleName,
          permissionsJson,
          specialty,
          avatarUrl,
          isStaff,
          branchIdsJson,
          isActive,
          joinedAt,
          inviteToken,
          existing.id,
          providerId,
        )
        .run();

      await bumpSyncVersion(db, providerId);
      const updated = await db.prepare('SELECT * FROM store_team WHERE id = ? LIMIT 1').bind(existing.id).first<StoreTeamRow>();
      return json({ member: updated ? mapStoreTeamRow(updated, roleMap) : null });
    }

    if (method === 'DELETE') {
      await db
        .prepare(
          "UPDATE bookings SET staff_member_id = '' WHERE staff_member_id = ? AND provider_id = ? AND booking_status IN ('pending', 'confirmed', 'checked_in')",
        )
        .bind(existing.id, providerId)
        .run();
      await db.prepare('DELETE FROM store_team WHERE id = ? AND provider_id = ?').bind(existing.id, providerId).run();
      await bumpSyncVersion(db, providerId);
      return json({ deleted: true, id: existing.id });
    }
  }

  const inviteMatch = /^\/api\/admin\/team\/([A-Za-z0-9_-]{4,64})\/invite$/.exec(path);
  if (inviteMatch && method === 'POST') {
    const existing = await db
      .prepare('SELECT * FROM store_team WHERE id = ? AND provider_id = ? LIMIT 1')
      .bind(inviteMatch[1], providerId)
      .first<StoreTeamRow>();
    if (!existing) return json({ error: 'Team member not found.' }, 404);

    const body = await readBody(request);
    const resetAccess = Boolean(body.resetAccess);
    if (existing.clerk_user_id && !resetAccess) {
      return json(
        { error: 'This member has already joined. Confirm resetAccess to generate a new invite link.' },
        409,
      );
    }

    const nextToken = createInviteToken();
    if (resetAccess) {
      await db
        .prepare('UPDATE store_team SET clerk_user_id = NULL, joined_at = ?, invite_token = ? WHERE id = ? AND provider_id = ?')
        .bind('', nextToken, existing.id, providerId)
        .run();
    } else {
      await db
        .prepare('UPDATE store_team SET invite_token = ? WHERE id = ? AND provider_id = ?')
        .bind(nextToken, existing.id, providerId)
        .run();
    }

    await bumpSyncVersion(db, providerId);
    const { roleMap } = await loadStoreRolesMap(db, providerId);
    const updated = await db.prepare('SELECT * FROM store_team WHERE id = ? LIMIT 1').bind(existing.id).first<StoreTeamRow>();
    return json({
      member: updated ? mapStoreTeamRow(updated, roleMap) : null,
      inviteToken: nextToken,
    });
  }

  return null;
}

export async function handlePublicInviteRoutes(
  request: Request,
  env: { DB: D1Database; AUTH_SECRET?: string; CLERK_ISSUER?: string },
  path: string,
  method: string,
  bumpSyncVersion: (db: D1Database, providerId: string) => Promise<void>,
): Promise<Response | null> {
  const previewMatch = /^\/api\/invites\/([A-Za-z0-9_-]{8,80})$/.exec(path);
  if (previewMatch && method === 'GET') {
    const memberRow = await env.DB.prepare('SELECT * FROM store_team WHERE invite_token = ? LIMIT 1')
      .bind(previewMatch[1])
      .first<StoreTeamRow>();
    if (!memberRow) {
      return json({ error: 'Invite link not found or already used.' }, 404);
    }

    const providerRow = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
      .bind(memberRow.provider_id)
      .first<ProviderRow>();
    if (!providerRow) {
      return json({ error: 'Store not found for this invite.' }, 404);
    }

    const { roleMap } = await loadStoreRolesMap(env.DB, providerRow.id);
    const mapped = mapStoreTeamRow(memberRow, roleMap);
    return json({
      invite: {
        storeName: providerRow.name,
        storeSlug: providerRow.slug,
        storeLogoUrl: providerRow.logo_url || '',
        storeAccentColor: providerRow.accent_color || '#8b5e68',
        memberName: mapped.displayName,
        roleName: mapped.roleName,
        specialty: mapped.specialty,
        isStaff: mapped.isStaff,
        permissions: mapped.permissions,
        alreadyJoined: Boolean(memberRow.clerk_user_id),
        isPaused: !memberRow.is_active,
      },
    });
  }

  const acceptMatch = /^\/api\/invites\/([A-Za-z0-9_-]{8,80})\/accept$/.exec(path);
  if (acceptMatch && method === 'POST') {
    const clerk = await verifyClerkRequest(request, env, { resolveEmailViaUserInfo: true });
    if (!clerk) {
      return json({ error: 'Sign in first before accepting this team invite.' }, 401);
    }

    const memberRow = await env.DB.prepare('SELECT * FROM store_team WHERE invite_token = ? LIMIT 1')
      .bind(acceptMatch[1])
      .first<StoreTeamRow>();
    if (!memberRow) {
      return json({ error: 'Invite link not found or already used.' }, 404);
    }
    if (!memberRow.is_active) {
      return json({ error: 'This team member slot is paused by the store owner.' }, 403);
    }

    const providerRow = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
      .bind(memberRow.provider_id)
      .first<ProviderRow>();
    if (!providerRow) {
      return json({ error: 'Store not found for this invite.' }, 404);
    }

    if (memberRow.clerk_user_id && memberRow.clerk_user_id !== clerk.clerkUserId) {
      return json({ error: 'This invite link was already claimed by another user.' }, 409);
    }

    const ownedStudio = await env.DB.prepare('SELECT id, name FROM providers WHERE clerk_user_id = ? LIMIT 1')
      .bind(clerk.clerkUserId)
      .first<{ id: string; name: string }>();
    if (ownedStudio) {
      if (ownedStudio.id === providerRow.id) {
        return json(
          {
            error: `You already own ${providerRow.name}. Share this invite link with your teammate instead of opening it with your owner account.`,
          },
          409,
        );
      }
      return json(
        {
          error: `This Clerk account already owns "${ownedStudio.name}". Sign in with another email/Google account to join ${providerRow.name}.`,
        },
        409,
      );
    }

    const nextEmail = (clerk.email || memberRow.email || '').trim().toLowerCase();
    if (nextEmail) {
      const dupMember = await env.DB.prepare(
        'SELECT id FROM store_team WHERE provider_id = ? AND LOWER(email) = ? AND id != ? LIMIT 1',
      )
        .bind(providerRow.id, nextEmail, memberRow.id)
        .first<{ id: string }>();
      if (dupMember) {
        return json({ error: 'This email is already linked to another member in this store.' }, 409);
      }
    }

    const joinedAt = memberRow.joined_at || new Date().toISOString();
    await env.DB.prepare(
      'UPDATE store_team SET clerk_user_id = ?, email = ?, invite_token = ?, joined_at = ? WHERE id = ? AND provider_id = ?',
    )
      .bind(clerk.clerkUserId, nextEmail, '', joinedAt, memberRow.id, providerRow.id)
      .run();

    await bumpSyncVersion(env.DB, providerRow.id);
    const { roleMap } = await loadStoreRolesMap(env.DB, providerRow.id);
    const mapped = mapStoreTeamRow({ ...memberRow, clerk_user_id: clerk.clerkUserId, email: nextEmail, joined_at: joinedAt }, roleMap);

    return json({
      accepted: true,
      storeSlug: providerRow.slug,
      storeName: providerRow.name,
      roleName: mapped.roleName,
    });
  }

  return null;
}
