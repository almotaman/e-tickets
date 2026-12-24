export type AuthScope = 'superadmin' | 'admin' | 'customer';

export const AUTH_SCOPES: readonly AuthScope[] = ['superadmin', 'admin', 'customer'] as const;

export const SCOPE_STORAGE_PREFIX = 'zahya:scopeSession:v1:';
export const ACTIVE_ATTEMPT_KEY = 'zahya:activeAuthAttempt:v1';
export const TAB_ATTEMPT_KEY = 'zahya:pendingTabAuth:v1';

export const AUTH_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export interface ScopeSessionRecord {
  status: 'signed_in' | 'signed_out';
  sessionId?: string;
  userId?: string;
  email?: string;
  updatedAt: number;
}

export interface PendingAuthAttempt {
  tabId: string;
  scope: AuthScope;
  knownSessionIds: string[];
  preActiveAtById: Record<string, number>;
  preClerkSessionId: string | null;
  interacted: boolean;
  sawSsoCallback: boolean;
  startedAt: number;
}

export interface MinimalSessionInfo {
  id: string;
  status?: string;
  userId?: string;
  lastActiveAtMs?: number;
}

export interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Classifies every Zahya route into one of 3 strictly independent auth surfaces:
 * - 'superadmin': /superadmin
 * - 'admin': /admin, /admin/*, /signup, /login, /join/*
 * - 'customer': /, /my-bookings, /check-in/*, /:slug, /s/:slug, legal/docs
 */
export function resolveAuthScope(pathname: string): AuthScope {
  const clean = (pathname || '/').split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  if (clean === '/superadmin' || clean.startsWith('/superadmin/')) {
    return 'superadmin';
  }
  if (
    clean === '/admin' ||
    clean.startsWith('/admin/') ||
    clean === '/signup' ||
    clean.startsWith('/signup/') ||
    clean === '/login' ||
    clean.startsWith('/login/') ||
    clean.startsWith('/join/')
  ) {
    return 'admin';
  }
  return 'customer';
}

export function scopeStorageKey(scope: AuthScope): string {
  return `${SCOPE_STORAGE_PREFIX}${scope}`;
}

export function readScopeSession(
  storage: Pick<MinimalStorage, 'getItem'> | null | undefined,
  scope: AuthScope,
): ScopeSessionRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(scopeStorageKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ScopeSessionRecord>;
    if (parsed.status === 'signed_out') {
      return {
        status: 'signed_out',
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      };
    }
    if (parsed.status === 'signed_in' && typeof parsed.sessionId === 'string' && parsed.sessionId.trim()) {
      return {
        status: 'signed_in',
        sessionId: parsed.sessionId.trim(),
        userId: typeof parsed.userId === 'string' ? parsed.userId : undefined,
        email: typeof parsed.email === 'string' ? parsed.email : undefined,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeScopeSession(
  storage: Pick<MinimalStorage, 'setItem' | 'removeItem'> | null | undefined,
  scope: AuthScope,
  record: ScopeSessionRecord | null,
): void {
  if (!storage) return;
  try {
    if (!record) {
      storage.removeItem(scopeStorageKey(scope));
      return;
    }
    storage.setItem(scopeStorageKey(scope), JSON.stringify(record));
  } catch {
    // Ignore storage quota or private browsing errors cleanly.
  }
}

/**
 * Returns every Clerk session ID actively pinned by Zahya scopes OTHER than `currentScope`.
 * Used before calling `clerk.signOut({ sessionId })` so signing out of one section
 * never revokes an account still signed into another section.
 */
export function listPinnedSessionIdsByOtherScopes(
  storage: Pick<MinimalStorage, 'getItem'> | null | undefined,
  currentScope: AuthScope,
): Set<string> {
  const pinned = new Set<string>();
  for (const scope of AUTH_SCOPES) {
    if (scope === currentScope) continue;
    const rec = readScopeSession(storage, scope);
    if (rec?.status === 'signed_in' && rec.sessionId) {
      pinned.add(rec.sessionId);
    }
  }
  return pinned;
}

/**
 * Picks the exact Clerk session that belongs to the current route's scope on initial boot.
 * Returns null whenever this scope has not explicitly signed in (or was signed out),
 * preventing Clerk from inheriting sessions from other Zahya sections.
 */
export function selectInitialSessionForScope<T extends { id: string }>(
  scope: AuthScope,
  signedInSessions: readonly T[],
  storage: Pick<MinimalStorage, 'getItem'> | null | undefined,
  options?: {
    tabAttempt?: PendingAuthAttempt | null;
    lastActiveSessionId?: string | null;
    hasAuthCallbackInUrl?: boolean;
  },
): T | null {
  const rec = readScopeSession(storage, scope);
  if (rec?.status === 'signed_in' && rec.sessionId) {
    return signedInSessions.find((s) => s.id === rec.sessionId) ?? null;
  }
  // If this tab is actively returning from a Clerk/OAuth flow initiated on this scope,
  // allow ClerkJS to keep its just-authenticated session active so ScopedAuthProvider can bind it.
  if (
    options?.tabAttempt &&
    options.tabAttempt.scope === scope &&
    options.tabAttempt.interacted &&
    (options.lastActiveSessionId || options.hasAuthCallbackInUrl)
  ) {
    if (options.lastActiveSessionId) {
      const matched = signedInSessions.find((s) => s.id === options.lastActiveSessionId);
      if (matched) return matched;
    }
    if (options.hasAuthCallbackInUrl && signedInSessions.length > 0) {
      return signedInSessions[signedInSessions.length - 1];
    }
  }
  return null;
}

export function isClerkOAuthCallbackLocation(search: string, hash: string, referrer = ''): boolean {
  const combined = `${search || ''} ${hash || ''}`.toLowerCase();
  if (
    combined.includes('__clerk') ||
    combined.includes('sso-callback') ||
    combined.includes('oauth_callback') ||
    combined.includes('/factor-')
  ) {
    return true;
  }
  const ref = (referrer || '').toLowerCase();
  return (
    ref.includes('.clerk.accounts.') ||
    ref.includes('accounts.google.') ||
    ref.includes('appleid.apple.')
  );
}

export function readPendingAuthAttempt(
  storage: Pick<MinimalStorage, 'getItem' | 'removeItem'> | null | undefined,
  key: string,
  now = Date.now(),
): PendingAuthAttempt | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingAuthAttempt>;
    if (
      typeof parsed.tabId !== 'string' ||
      (parsed.scope !== 'superadmin' && parsed.scope !== 'admin' && parsed.scope !== 'customer') ||
      typeof parsed.startedAt !== 'number'
    ) {
      return null;
    }
    if (now - parsed.startedAt > AUTH_ATTEMPT_TTL_MS) {
      storage.removeItem(key);
      return null;
    }
    return {
      tabId: parsed.tabId,
      scope: parsed.scope,
      knownSessionIds: Array.isArray(parsed.knownSessionIds)
        ? parsed.knownSessionIds.filter((v): v is string => typeof v === 'string')
        : [],
      preActiveAtById:
        parsed.preActiveAtById && typeof parsed.preActiveAtById === 'object'
          ? (parsed.preActiveAtById as Record<string, number>)
          : {},
      preClerkSessionId: typeof parsed.preClerkSessionId === 'string' ? parsed.preClerkSessionId : null,
      interacted: Boolean(parsed.interacted),
      sawSsoCallback: Boolean(parsed.sawSsoCallback),
      startedAt: parsed.startedAt,
    };
  } catch {
    return null;
  }
}

export function writePendingAuthAttempt(
  storage: Pick<MinimalStorage, 'setItem' | 'removeItem'> | null | undefined,
  key: string,
  attempt: PendingAuthAttempt | null,
): void {
  if (!storage) return;
  try {
    if (!attempt) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(attempt));
  } catch {
    // Ignore storage restriction errors.
  }
}

/**
 * Resolves whether a newly updated Clerk session belongs to this tab's pending sign-in/sign-up attempt.
 * Strictly ignores passive mounts or sessions created by another tab, while supporting both brand-new
 * sessions and reusing an existing Google/email account on a new Zahya section via OAuth or inline sign-in.
 */
export function findClaimableSessionFromAuthAttempt(params: {
  attempt: PendingAuthAttempt | null;
  activeAttemptOnDevice: PendingAuthAttempt | null;
  currentScope: AuthScope;
  currentTabId: string;
  sessions: readonly MinimalSessionInfo[];
  clerkActiveSessionId: string | null;
  hasAuthCallbackInUrl: boolean;
}): MinimalSessionInfo | null {
  const {
    attempt,
    activeAttemptOnDevice,
    currentScope,
    currentTabId,
    sessions,
    clerkActiveSessionId,
    hasAuthCallbackInUrl,
  } = params;

  const candidate =
    attempt && attempt.scope === currentScope && attempt.tabId === currentTabId
      ? attempt
      : activeAttemptOnDevice &&
          activeAttemptOnDevice.scope === currentScope &&
          activeAttemptOnDevice.tabId === currentTabId
        ? activeAttemptOnDevice
        : null;

  if (!candidate || !candidate.interacted) return null;

  // Guard against another tab initiating a newer auth flow in the same browser.
  if (
    activeAttemptOnDevice &&
    activeAttemptOnDevice.tabId !== currentTabId &&
    activeAttemptOnDevice.startedAt >= candidate.startedAt
  ) {
    return null;
  }

  const activeSessions = sessions.filter((s) => !s.status || s.status === 'active');
  const knownSet = new Set(candidate.knownSessionIds);

  // Rule 1: brand-new session created while this tab's attempt was armed.
  const brandNew = activeSessions.filter((s) => !knownSet.has(s.id));
  if (brandNew.length > 0) {
    const activeNew = clerkActiveSessionId ? brandNew.find((s) => s.id === clerkActiveSessionId) : undefined;
    return activeNew ?? brandNew[brandNew.length - 1];
  }

  // Rule 2: user signed in (or returned from Google/Apple OAuth) using an account that already had
  // a session in another Zahya section (so Clerk kept the same session ID).
  if (clerkActiveSessionId) {
    const activeSess = activeSessions.find((s) => s.id === clerkActiveSessionId);
    if (activeSess) {
      const transitionedFromNull = candidate.preClerkSessionId === null;
      const prevAt = candidate.preActiveAtById[activeSess.id] ?? 0;
      const bumped = typeof activeSess.lastActiveAtMs === 'number' && activeSess.lastActiveAtMs > prevAt;
      if (transitionedFromNull || bumped || hasAuthCallbackInUrl || candidate.sawSsoCallback) {
        return activeSess;
      }
    }
  }

  return null;
}

/**
 * Decodes the `sub` claim from a standard JWT without external crypto dependencies,
 * allowing client-side sanity checks that a minted Bearer token matches the scoped user.
 */
export function readJwtSubject(token: string | null | undefined): string {
  if (!token) return '';
  const parts = token.split('.');
  if (parts.length !== 3) return '';
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const json = atob(padded);
    const payload = JSON.parse(json) as { sub?: unknown };
    return typeof payload.sub === 'string' ? payload.sub : '';
  } catch {
    return '';
  }
}

export function authScopeLabel(scope: AuthScope, lang: 'en' | 'ar' = 'en'): string {
  if (lang === 'ar') {
    if (scope === 'superadmin') return 'الإدارة العليا';
    if (scope === 'admin') return 'إدارة المتجر';
    return 'حساب العميل';
  }
  if (scope === 'superadmin') return 'Superadmin';
  if (scope === 'admin') return 'Store Admin';
  return 'Customer';
}
