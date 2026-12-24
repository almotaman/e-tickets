import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_ATTEMPT_KEY,
  authScopeLabel,
  findClaimableSessionFromAuthAttempt,
  listPinnedSessionIdsByOtherScopes,
  readJwtSubject,
  readPendingAuthAttempt,
  readScopeSession,
  resolveAuthScope,
  selectInitialSessionForScope,
  writePendingAuthAttempt,
  writeScopeSession,
  type MinimalStorage,
} from './authScope.ts';

function createMemoryStorage(): MinimalStorage {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('resolveAuthScope strictly separates superadmin, store admin, and customer paths', () => {
  assert.equal(resolveAuthScope('/superadmin'), 'superadmin');
  assert.equal(resolveAuthScope('/superadmin/'), 'superadmin');
  assert.equal(resolveAuthScope('/superadmin?tab=upgrades'), 'superadmin');

  assert.equal(resolveAuthScope('/admin'), 'admin');
  assert.equal(resolveAuthScope('/admin/login'), 'admin');
  assert.equal(resolveAuthScope('/admin/upgrade?feature=instagram'), 'admin');
  assert.equal(resolveAuthScope('/signup'), 'admin');
  assert.equal(resolveAuthScope('/login'), 'admin');
  assert.equal(resolveAuthScope('/join/inv_abc123'), 'admin');

  assert.equal(resolveAuthScope('/'), 'customer');
  assert.equal(resolveAuthScope('/?tab=bookings'), 'customer');
  assert.equal(resolveAuthScope('/my-bookings'), 'customer');
  assert.equal(resolveAuthScope('/lubna-store'), 'customer');
  assert.equal(resolveAuthScope('/s/melanin/service/svc_1'), 'customer');
  assert.equal(resolveAuthScope('/check-in/tok_123'), 'customer');
  assert.equal(resolveAuthScope('/privacy'), 'customer');
});

test('per-scope session storage keeps superadmin, admin, and customer completely independent', () => {
  const storage = createMemoryStorage();

  writeScopeSession(storage, 'admin', {
    status: 'signed_in',
    sessionId: 'sess_moneywize',
    userId: 'user_money',
    email: 'moneywizemotaman@gmail.com',
    updatedAt: 1000,
  });

  // Other sections remain disconnected/signed out even while admin is signed in.
  assert.equal(readScopeSession(storage, 'superadmin'), null);
  assert.equal(readScopeSession(storage, 'customer'), null);

  writeScopeSession(storage, 'superadmin', {
    status: 'signed_in',
    sessionId: 'sess_almotaman',
    userId: 'user_founder',
    email: 'almotamanabdalbagy@gmail.com',
    updatedAt: 2000,
  });

  // Admin stays pinned to moneywizemotaman; customer stays disconnected.
  assert.equal(readScopeSession(storage, 'admin')?.sessionId, 'sess_moneywize');
  assert.equal(readScopeSession(storage, 'superadmin')?.sessionId, 'sess_almotaman');
  assert.equal(readScopeSession(storage, 'customer'), null);

  const sessions = [
    { id: 'sess_moneywize', user: 'moneywizemotaman' },
    { id: 'sess_almotaman', user: 'almotamanabdalbagy' },
  ];

  assert.equal(selectInitialSessionForScope('admin', sessions, storage)?.id, 'sess_moneywize');
  assert.equal(selectInitialSessionForScope('superadmin', sessions, storage)?.id, 'sess_almotaman');
  assert.equal(selectInitialSessionForScope('customer', sessions, storage), null);

  // Signing out superadmin never affects admin's session list or Clerk revocation decision.
  const usedByOthersWhenSigningOutSuperadmin = listPinnedSessionIdsByOtherScopes(storage, 'superadmin');
  assert.equal(usedByOthersWhenSigningOutSuperadmin.has('sess_moneywize'), true);
  assert.equal(usedByOthersWhenSigningOutSuperadmin.has('sess_almotaman'), false);

  writeScopeSession(storage, 'superadmin', { status: 'signed_out', updatedAt: 3000 });
  assert.equal(readScopeSession(storage, 'admin')?.sessionId, 'sess_moneywize');
  assert.equal(selectInitialSessionForScope('superadmin', sessions, storage), null);
});

test('listPinnedSessionIdsByOtherScopes protects shared Clerk session if user intentionally picked it in two scopes', () => {
  const storage = createMemoryStorage();
  writeScopeSession(storage, 'superadmin', {
    status: 'signed_in',
    sessionId: 'sess_shared',
    updatedAt: 1000,
  });
  writeScopeSession(storage, 'admin', {
    status: 'signed_in',
    sessionId: 'sess_shared',
    updatedAt: 2000,
  });

  // Signing out of admin still sees superadmin pinning sess_shared -> do not revoke sess_shared on Clerk.
  assert.equal(listPinnedSessionIdsByOtherScopes(storage, 'admin').has('sess_shared'), true);

  // Signing out admin sets admin to signed_out while superadmin keeps sess_shared.
  writeScopeSession(storage, 'admin', { status: 'signed_out', updatedAt: 3000 });
  assert.equal(listPinnedSessionIdsByOtherScopes(storage, 'superadmin').has('sess_shared'), false);
  assert.equal(readScopeSession(storage, 'superadmin')?.sessionId, 'sess_shared');
});

test('findClaimableSessionFromAuthAttempt claims new sessions and reused OAuth accounts cleanly without stealing', () => {
  const now = 5000;
  const tab2Attempt = {
    tabId: 'tab_super',
    scope: 'superadmin' as const,
    knownSessionIds: ['sess_money'],
    preActiveAtById: { sess_money: 1000 },
    preClerkSessionId: null,
    interacted: true,
    sawSsoCallback: false,
    startedAt: 4000,
  };

  // Tab 1 (admin) sitting on a sign-in page must NEVER steal sess_almotaman created by Tab 2 (superadmin).
  const stolenByTab1 = findClaimableSessionFromAuthAttempt({
    attempt: {
      tabId: 'tab_admin',
      scope: 'admin',
      knownSessionIds: ['sess_money'],
      preActiveAtById: { sess_money: 1000 },
      preClerkSessionId: null,
      interacted: true,
      sawSsoCallback: false,
      startedAt: 3000,
    },
    activeAttemptOnDevice: tab2Attempt,
    currentScope: 'admin',
    currentTabId: 'tab_admin',
    sessions: [
      { id: 'sess_money', status: 'active', lastActiveAtMs: 1000 },
      { id: 'sess_almotaman', status: 'active', lastActiveAtMs: 4900 },
    ],
    clerkActiveSessionId: 'sess_almotaman',
    hasAuthCallbackInUrl: false,
  });
  assert.equal(stolenByTab1, null);

  // Tab 2 (superadmin) cleanly claims sess_almotaman.
  const claimedByTab2 = findClaimableSessionFromAuthAttempt({
    attempt: tab2Attempt,
    activeAttemptOnDevice: tab2Attempt,
    currentScope: 'superadmin',
    currentTabId: 'tab_super',
    sessions: [
      { id: 'sess_money', status: 'active', lastActiveAtMs: 1000 },
      { id: 'sess_almotaman', status: 'active', lastActiveAtMs: 4900 },
    ],
    clerkActiveSessionId: 'sess_almotaman',
    hasAuthCallbackInUrl: false,
  });
  assert.equal(claimedByTab2?.id, 'sess_almotaman');

  // Re-signing in with the SAME Google account (e.g. moneywizemotaman on Customer after signing in on Admin):
  // Clerk reuses sess_money, transitioning clerkActiveSessionId from null -> sess_money or via SSO callback.
  const sameGoogleOnCustomer = findClaimableSessionFromAuthAttempt({
    attempt: {
      tabId: 'tab_cust',
      scope: 'customer',
      knownSessionIds: ['sess_money'],
      preActiveAtById: { sess_money: 1000 },
      preClerkSessionId: null,
      interacted: true,
      sawSsoCallback: true,
      startedAt: now,
    },
    activeAttemptOnDevice: null,
    currentScope: 'customer',
    currentTabId: 'tab_cust',
    sessions: [{ id: 'sess_money', status: 'active', lastActiveAtMs: 1000 }],
    clerkActiveSessionId: 'sess_money',
    hasAuthCallbackInUrl: false,
  });
  assert.equal(sameGoogleOnCustomer?.id, 'sess_money');

  // Idle mount (interacted: false) must NEVER auto-claim an existing session.
  const idleNoSteal = findClaimableSessionFromAuthAttempt({
    attempt: {
      tabId: 'tab_cust',
      scope: 'customer',
      knownSessionIds: ['sess_money'],
      preActiveAtById: { sess_money: 1000 },
      preClerkSessionId: null,
      interacted: false,
      sawSsoCallback: false,
      startedAt: now,
    },
    activeAttemptOnDevice: null,
    currentScope: 'customer',
    currentTabId: 'tab_cust',
    sessions: [{ id: 'sess_money', status: 'active', lastActiveAtMs: 1000 }],
    clerkActiveSessionId: 'sess_money',
    hasAuthCallbackInUrl: false,
  });
  assert.equal(idleNoSteal, null);

  // selectInitialSessionForScope preserves Clerk's lastActiveSessionId ONLY when returning from interacted attempt.
  const bootSessions = [{ id: 'sess_money' }];
  assert.equal(
    selectInitialSessionForScope('customer', bootSessions, createMemoryStorage(), {
      tabAttempt: {
        tabId: 'tab_cust',
        scope: 'customer',
        knownSessionIds: ['sess_money'],
        preActiveAtById: {},
        preClerkSessionId: null,
        interacted: true,
        sawSsoCallback: true,
        startedAt: now,
      },
      lastActiveSessionId: 'sess_money',
      hasAuthCallbackInUrl: false,
    })?.id,
    'sess_money',
  );

  // Expired pending attempts are evicted automatically.
  const deviceStorage = createMemoryStorage();
  writePendingAuthAttempt(deviceStorage, ACTIVE_ATTEMPT_KEY, tab2Attempt);
  assert.equal(readPendingAuthAttempt(deviceStorage, ACTIVE_ATTEMPT_KEY, 4000 + 20 * 60_000), null);
});

test('readJwtSubject decodes JWT user ID cleanly and returns empty on invalid tokens', () => {
  const payload = Buffer.from(JSON.stringify({ sub: 'user_abc123', exp: 9999999999 })).toString('base64url');
  assert.equal(readJwtSubject(`hdr.${payload}.sig`), 'user_abc123');
  assert.equal(readJwtSubject('not-a-jwt'), '');
  assert.equal(readJwtSubject(null), '');
  assert.equal(authScopeLabel('superadmin', 'en'), 'Superadmin');
  assert.equal(authScopeLabel('admin', 'ar'), 'إدارة المتجر');
});
