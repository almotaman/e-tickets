import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInviteToken,
  handleAdminTeamAndRolesRoutes,
  handlePublicInviteRoutes,
} from './teamAdmin.ts';
import type { ProviderRow, StoreTeamRow } from './db.ts';

const SAMPLE_PROVIDER: ProviderRow = {
  id: 'prv_team_test',
  clerk_user_id: 'user_owner_1',
  slug: 'saha-studio',
  name: 'Saha Beauty Studio',
  email: 'owner@example.com',
  password_hash: 'hash',
  tagline: '',
  business_type: 'salon',
  logo_url: '',
  accent_color: '#8b5e68',
  studio_address: 'Cairo',
  studio_maps_url: '',
  whatsapp_number: '201286667988',
  instagram_handle: '@saha',
  instapay_handle: 'saha@instapay',
  vodafone_cash_number: '01280249587',
  bankak_account: '',
  currency_mode: 'EGP',
  deposit_percent: 25,
  offers_home_service: 1,
  open_hour: 10,
  close_hour: 22,
  working_days: '["Saturday"]',
  service_categories: '["Makeup"]',
  is_active: 1,
  sync_version: 1,
  created_at: '2026-12-20T00:00:00Z',
};

test('createInviteToken generates cryptographic inv_ tokens and POST /api/admin/team issues invite link', async () => {
  const token = createInviteToken();
  assert.match(token, /^inv_[a-f0-9]{32}$/);

  const teamRows = new Map<string, StoreTeamRow>();
  const mockDb = {
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          return {
            async all<T>() {
              return { results: [] as T[] };
            },
            async first<T>() {
              if (sql.includes('COUNT(*) AS cnt')) {
                return { cnt: teamRows.size } as unknown as T;
              }
              if (sql.includes('FROM store_team WHERE id = ?')) {
                return (teamRows.get(String(params[0])) ?? null) as unknown as T;
              }
              return null as unknown as T;
            },
            async run() {
              if (sql.includes('INSERT INTO store_team')) {
                const row: StoreTeamRow = {
                  id: String(params[0]),
                  provider_id: String(params[1]),
                  clerk_user_id: null,
                  email: String(params[2]),
                  display_name: String(params[3]),
                  role_id: String(params[4]),
                  role_name: String(params[5]),
                  permissions: String(params[6]),
                  specialty: String(params[7]),
                  avatar_url: String(params[8]),
                  is_staff: Number(params[9]),
                  service_ids: '[]',
                  branch_ids: String(params[10]),
                  is_active: Number(params[11]),
                  sort_order: Number(params[12]),
                  created_at: String(params[13]),
                  joined_at: '',
                  invite_token: String(params[14]),
                };
                teamRows.set(row.id, row);
              }
              if (sql.includes('UPDATE store_team SET invite_token = ?')) {
                const existing = teamRows.get(String(params[1]));
                if (existing) existing.invite_token = String(params[0]);
              }
              return { success: true };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const createReq = new Request('https://www.zahya.tech/api/admin/team', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'Nadia', roleId: 'preset_staff', specialty: 'Bridal Makeup' }),
  });
  const createRes = await handleAdminTeamAndRolesRoutes(
    createReq,
    mockDb,
    SAMPLE_PROVIDER.id,
    SAMPLE_PROVIDER.email,
    '/api/admin/team',
    'POST',
    async () => {},
  );
  assert.ok(createRes);
  assert.equal(createRes.status, 201);
  const createdJson = (await createRes.json()) as {
    member: { id: string; displayName: string; inviteToken: string };
  };
  assert.equal(createdJson.member.displayName, 'Nadia');
  assert.match(createdJson.member.inviteToken, /^inv_[a-f0-9]{32}$/);

  const firstToken = createdJson.member.inviteToken;
  const rotateReq = new Request(`https://www.zahya.tech/api/admin/team/${createdJson.member.id}/invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const rotateRes = await handleAdminTeamAndRolesRoutes(
    rotateReq,
    mockDb,
    SAMPLE_PROVIDER.id,
    SAMPLE_PROVIDER.email,
    `/api/admin/team/${createdJson.member.id}/invite`,
    'POST',
    async () => {},
  );
  assert.ok(rotateRes);
  assert.equal(rotateRes.status, 200);
  const rotatedJson = (await rotateRes.json()) as { inviteToken: string };
  assert.match(rotatedJson.inviteToken, /^inv_[a-f0-9]{32}$/);
  assert.notEqual(rotatedJson.inviteToken, firstToken);
});

test('handlePublicInviteRoutes serves safe preview without leaking email and rejects unauth accept with 401', async () => {
  const inviteRow: StoreTeamRow = {
    id: 'tm_invite_1',
    provider_id: SAMPLE_PROVIDER.id,
    clerk_user_id: null,
    email: 'secret-staff-email@gmail.com',
    display_name: 'Nadia',
    role_id: 'preset_staff',
    role_name: 'Staff / Specialist',
    permissions: '["view_schedule"]',
    specialty: 'Hair Stylist',
    avatar_url: '',
    is_staff: 1,
    service_ids: '[]',
    is_active: 1,
    sort_order: 0,
    created_at: '2026-12-20T00:00:00Z',
    joined_at: '',
    invite_token: 'inv_11223344556677889900aabbccddeeff',
  };

  const mockDb = {
    prepare(sql: string) {
      return {
        bind(param: unknown) {
          return {
            async all<T>() {
              return { results: [] as T[] };
            },
            async first<T>() {
              if (sql.includes('FROM store_team WHERE invite_token = ?')) {
                return (param === inviteRow.invite_token ? inviteRow : null) as unknown as T;
              }
              if (sql.includes('FROM providers WHERE id = ?')) {
                return SAMPLE_PROVIDER as unknown as T;
              }
              return null as unknown as T;
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const previewRes = await handlePublicInviteRoutes(
    new Request(`https://www.zahya.tech/api/invites/${inviteRow.invite_token}`),
    { DB: mockDb },
    `/api/invites/${inviteRow.invite_token}`,
    'GET',
    async () => {},
  );
  assert.ok(previewRes);
  assert.equal(previewRes.status, 200);
  const rawPreview = await previewRes.text();
  assert.doesNotMatch(rawPreview, /secret-staff-email@gmail\.com/);
  const parsed = JSON.parse(rawPreview) as {
    invite: { storeName: string; memberName: string; roleName: string; alreadyJoined: boolean };
  };
  assert.equal(parsed.invite.storeName, 'Saha Beauty Studio');
  assert.equal(parsed.invite.memberName, 'Nadia');
  assert.equal(parsed.invite.alreadyJoined, false);

  const acceptRes = await handlePublicInviteRoutes(
    new Request(`https://www.zahya.tech/api/invites/${inviteRow.invite_token}/accept`, { method: 'POST' }),
    { DB: mockDb, CLERK_ISSUER: 'https://full-pony-4810.clerk.accounts.dev' },
    `/api/invites/${inviteRow.invite_token}/accept`,
    'POST',
    async () => {},
  );
  assert.ok(acceptRes);
  assert.equal(acceptRes.status, 401);
});
