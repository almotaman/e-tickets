import { useClerk, useSessionList } from '@clerk/react';
import type { GetTokenOptions, SessionResource, UserResource } from '@clerk/shared/types';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ACTIVE_ATTEMPT_KEY,
  TAB_ATTEMPT_KEY,
  findClaimableSessionFromAuthAttempt,
  isClerkOAuthCallbackLocation,
  listPinnedSessionIdsByOtherScopes,
  readJwtSubject,
  readPendingAuthAttempt,
  readScopeSession,
  scopeStorageKey,
  writePendingAuthAttempt,
  writeScopeSession,
  type AuthScope,
  type MinimalSessionInfo,
  type PendingAuthAttempt,
} from '../../shared/authScope.ts';
import { hasClerkAuthCallbackInUrl } from '../../shared/passUi.ts';

function getBrowserLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function getBrowserSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function getOrCreateTabId(): string {
  const ss = getBrowserSessionStorage();
  const key = 'zahya:tabId:v1';
  if (ss) {
    try {
      const existing = ss.getItem(key);
      if (existing) return existing;
      const fresh = `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
      ss.setItem(key, fresh);
      return fresh;
    } catch {
      // Ignore sessionStorage errors cleanly.
    }
  }
  return `tab_${Math.random().toString(36).slice(2, 10)}`;
}

function isSessionActive(s: SessionResource): boolean {
  return !s.status || s.status === 'active';
}

function sessionPrimaryEmail(s: SessionResource | null | undefined): string {
  if (!s) return '';
  return (
    s.user?.primaryEmailAddress?.emailAddress?.trim().toLowerCase() ||
    s.publicUserData?.identifier?.trim().toLowerCase() ||
    ''
  );
}

function buildPendingAttempt(
  tabId: string,
  scope: AuthScope,
  sessions: readonly SessionResource[],
  preClerkSessionId: string | null,
  interacted: boolean,
  sawSsoCallback: boolean,
): PendingAuthAttempt {
  const active = sessions.filter(isSessionActive);
  const preActiveAtById: Record<string, number> = {};
  for (const s of active) {
    const t = s.lastActiveAt ? new Date(s.lastActiveAt).getTime() : 0;
    if (Number.isFinite(t) && t > 0) {
      preActiveAtById[s.id] = t;
    }
  }
  return {
    tabId,
    scope,
    knownSessionIds: active.map((s) => s.id),
    preActiveAtById,
    preClerkSessionId,
    interacted,
    sawSsoCallback,
    startedAt: Date.now(),
  };
}

export interface ScopedAuthContextValue {
  scope: AuthScope;
  isLoaded: boolean;
  isSignedIn: boolean;
  sessionId: string | null;
  session: SessionResource | null;
  user: UserResource | null;
  email: string;
  otherBrowserSessions: SessionResource[];
  getToken: (options?: GetTokenOptions) => Promise<string | null>;
  signOutScope: () => Promise<void>;
  selectSessionForScope: (sessionId: string) => void;
  armAuthAttempt: (interactive?: boolean) => void;
  openScopedSignIn: (opts?: { fallbackRedirectUrl?: string }) => void;
  openScopedSignUp: (opts?: { fallbackRedirectUrl?: string }) => void;
}

const ScopedAuthContext = createContext<ScopedAuthContextValue | null>(null);

export function ScopedAuthProvider({
  scope,
  children,
}: {
  scope: AuthScope;
  children: ReactNode;
}) {
  const clerk = useClerk();
  const { isLoaded: sessionsLoaded, sessions } = useSessionList();
  const tabIdRef = useRef<string>('');
  if (!tabIdRef.current) {
    tabIdRef.current = getOrCreateTabId();
  }

  const [revision, setRevision] = useState(0);
  const sessionsRef = useRef<SessionResource[]>(sessions ?? []);
  sessionsRef.current = sessions ?? [];

  // Re-evaluate whenever Clerk emits client/session events, hash changes, or another tab updates scope storage.
  useEffect(() => {
    const unsub = clerk.addListener(() => {
      setRevision((r) => r + 1);
    });
    const onHash = () => setRevision((r) => r + 1);
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === scopeStorageKey(scope)) {
        setRevision((r) => r + 1);
      }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('storage', onStorage);
    return () => {
      if (typeof unsub === 'function') unsub();
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('storage', onStorage);
    };
  }, [clerk, scope]);

  const isLoaded = Boolean(sessionsLoaded && clerk.loaded);
  const activeSessions = useMemo(
    () => (sessions ?? []).filter(isSessionActive),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, revision],
  );

  // Resolve this route scope's explicitly pinned session (never falls back to another scope).
  const storedRecord = useMemo(() => {
    void revision;
    return readScopeSession(getBrowserLocalStorage(), scope);
  }, [scope, revision]);

  const pinnedSession = useMemo(() => {
    if (!storedRecord || storedRecord.status !== 'signed_in' || !storedRecord.sessionId) {
      return null;
    }
    return activeSessions.find((s) => s.id === storedRecord.sessionId) ?? null;
  }, [activeSessions, storedRecord]);

  // If this scope points to a Clerk session that expired or was revoked, clear the dead pointer cleanly.
  useEffect(() => {
    if (!isLoaded) return;
    if (storedRecord?.status === 'signed_in' && storedRecord.sessionId && !pinnedSession) {
      writeScopeSession(getBrowserLocalStorage(), scope, null);
      setRevision((r) => r + 1);
    }
  }, [isLoaded, pinnedSession, scope, storedRecord]);

  const armAuthAttempt = useCallback((interactive = true) => {
    const ss = getBrowserSessionStorage();
    const ls = getBrowserLocalStorage();
    const existing = readPendingAuthAttempt(ss, TAB_ATTEMPT_KEY);
    const hasCallback =
      typeof window !== 'undefined' &&
      isClerkOAuthCallbackLocation(
        window.location.search,
        window.location.hash,
        typeof document !== 'undefined' ? document.referrer : '',
      );

    // On passive mount after returning from Google/Apple OAuth redirect, NEVER overwrite an
    // existing interactive attempt from before the redirect!
    if (!interactive && existing && existing.scope === scope && existing.tabId === tabIdRef.current) {
      if (hasCallback && !existing.sawSsoCallback) {
        const updated = { ...existing, sawSsoCallback: true };
        writePendingAuthAttempt(ss, TAB_ATTEMPT_KEY, updated);
        if (readPendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY)?.tabId === tabIdRef.current) {
          writePendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY, updated);
        }
      }
      return;
    }

    // Also preserve preClerkSessionId & startedAt if the user already started interacting in this tab/scope
    // and is now navigating cleanly (or returned to SSO callback hash).
    const attempt = buildPendingAttempt(
      tabIdRef.current,
      scope,
      sessionsRef.current,
      clerk.session?.id ?? null,
      interactive,
      hasCallback || Boolean(existing?.scope === scope && existing.sawSsoCallback),
    );
    writePendingAuthAttempt(ss, TAB_ATTEMPT_KEY, attempt);
    if (interactive) {
      writePendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY, attempt);
    }
  }, [clerk.session?.id, scope]);

  // Claim a newly completed SignIn / SignUp / OAuth return strictly for the tab & scope that started it.
  useEffect(() => {
    if (!isLoaded) return;
    const ss = getBrowserSessionStorage();
    const ls = getBrowserLocalStorage();
    let tabAttempt = readPendingAuthAttempt(ss, TAB_ATTEMPT_KEY);
    let deviceAttempt = readPendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY);
    if (!tabAttempt && !deviceAttempt) return;

    const hasCallback =
      typeof window !== 'undefined' &&
      (hasClerkAuthCallbackInUrl(window.location.search, window.location.hash) ||
        isClerkOAuthCallbackLocation(
          window.location.search,
          window.location.hash,
          typeof document !== 'undefined' ? document.referrer : '',
        ));

    if (hasCallback && tabAttempt && tabAttempt.scope === scope && !tabAttempt.sawSsoCallback) {
      tabAttempt = { ...tabAttempt, sawSsoCallback: true };
      writePendingAuthAttempt(ss, TAB_ATTEMPT_KEY, tabAttempt);
      if (deviceAttempt?.tabId === tabIdRef.current) {
        deviceAttempt = { ...deviceAttempt, sawSsoCallback: true };
        writePendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY, deviceAttempt);
      }
    }

    const minimalSessions: MinimalSessionInfo[] = activeSessions.map((s) => ({
      id: s.id,
      status: s.status,
      userId: s.user?.id,
      lastActiveAtMs: s.lastActiveAt ? new Date(s.lastActiveAt).getTime() : 0,
    }));

    const claimed = findClaimableSessionFromAuthAttempt({
      attempt: tabAttempt,
      activeAttemptOnDevice: deviceAttempt,
      currentScope: scope,
      currentTabId: tabIdRef.current,
      sessions: minimalSessions,
      clerkActiveSessionId: clerk.session?.id ?? null,
      hasAuthCallbackInUrl: hasCallback,
    });

    if (!claimed) return;

    const matchedSession = activeSessions.find((s) => s.id === claimed.id);
    if (!matchedSession) return;

    writeScopeSession(ls, scope, {
      status: 'signed_in',
      sessionId: matchedSession.id,
      userId: matchedSession.user?.id,
      email: sessionPrimaryEmail(matchedSession),
      updatedAt: Date.now(),
    });
    writePendingAuthAttempt(ss, TAB_ATTEMPT_KEY, null);
    if (deviceAttempt?.tabId === tabIdRef.current) {
      writePendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY, null);
    }
    setRevision((r) => r + 1);
  }, [activeSessions, clerk.session?.id, isLoaded, revision, scope]);

  const selectSessionForScope = useCallback(
    (sessionId: string) => {
      const target = sessionsRef.current.find((s) => s.id === sessionId && isSessionActive(s));
      if (!target) return;
      writeScopeSession(getBrowserLocalStorage(), scope, {
        status: 'signed_in',
        sessionId: target.id,
        userId: target.user?.id,
        email: sessionPrimaryEmail(target),
        updatedAt: Date.now(),
      });
      writePendingAuthAttempt(getBrowserSessionStorage(), TAB_ATTEMPT_KEY, null);
      const ls = getBrowserLocalStorage();
      const devAttempt = readPendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY);
      if (devAttempt?.tabId === tabIdRef.current) {
        writePendingAuthAttempt(ls, ACTIVE_ATTEMPT_KEY, null);
      }
      setRevision((r) => r + 1);
    },
    [scope],
  );

  const openScopedSignIn = useCallback(
    (opts?: { fallbackRedirectUrl?: string }) => {
      armAuthAttempt();
      const fallback =
        opts?.fallbackRedirectUrl ||
        (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');
      clerk.openSignIn({ fallbackRedirectUrl: fallback });
    },
    [armAuthAttempt, clerk],
  );

  const openScopedSignUp = useCallback(
    (opts?: { fallbackRedirectUrl?: string }) => {
      armAuthAttempt();
      const fallback =
        opts?.fallbackRedirectUrl ||
        (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');
      clerk.openSignUp({ fallbackRedirectUrl: fallback });
    },
    [armAuthAttempt, clerk],
  );

  const pinnedSessionId = pinnedSession?.id ?? null;

  const getToken = useCallback(
    async (options?: GetTokenOptions): Promise<string | null> => {
      if (!pinnedSessionId) return null;
      const target = sessionsRef.current.find((s) => s.id === pinnedSessionId && isSessionActive(s));
      if (!target) return null;

      let token = await target.getToken(options).catch(() => null);
      const expectedUserId = target.user?.id || '';
      if (token) {
        const sub = readJwtSubject(token);
        if (!expectedUserId || !sub || sub === expectedUserId) {
          return token;
        }
      }

      // Fallback only if Clerk requires the target session active on this client before minting a JWT.
      if (clerk.session?.id !== target.id && typeof clerk.setActive === 'function') {
        await clerk
          .setActive({
            session: target.id,
            navigate: () => {},
          })
          .catch(() => {});
        token = await target.getToken(options).catch(() => null);
        if (token) {
          const sub = readJwtSubject(token);
          if (!expectedUserId || !sub || sub === expectedUserId) {
            return token;
          }
        }
      }
      return token;
    },
    [clerk, pinnedSessionId],
  );

  const signOutScope = useCallback(async () => {
    const ls = getBrowserLocalStorage();
    const targetId =
      pinnedSessionId || readScopeSession(ls, scope)?.sessionId || '';

    writeScopeSession(ls, scope, {
      status: 'signed_out',
      updatedAt: Date.now(),
    });
    writePendingAuthAttempt(getBrowserSessionStorage(), TAB_ATTEMPT_KEY, null);
    setRevision((r) => r + 1);

    if (targetId && clerk.loaded) {
      const usedElsewhere = listPinnedSessionIdsByOtherScopes(ls, scope);
      if (!usedElsewhere.has(targetId)) {
        await clerk.signOut(() => {}, { sessionId: targetId }).catch(() => {});
      }
    }
  }, [clerk, pinnedSessionId, scope]);

  const otherBrowserSessions = useMemo(
    () => activeSessions.filter((s) => s.id !== pinnedSessionId),
    [activeSessions, pinnedSessionId],
  );

  const value = useMemo<ScopedAuthContextValue>(() => {
    const user = pinnedSession?.user ?? null;
    const email = sessionPrimaryEmail(pinnedSession);
    return {
      scope,
      isLoaded,
      isSignedIn: Boolean(isLoaded && pinnedSession),
      sessionId: pinnedSessionId,
      session: pinnedSession,
      user,
      email,
      otherBrowserSessions,
      getToken,
      signOutScope,
      selectSessionForScope,
      armAuthAttempt,
      openScopedSignIn,
      openScopedSignUp,
    };
  }, [
    armAuthAttempt,
    getToken,
    isLoaded,
    openScopedSignIn,
    openScopedSignUp,
    otherBrowserSessions,
    pinnedSession,
    pinnedSessionId,
    scope,
    selectSessionForScope,
    signOutScope,
  ]);

  return <ScopedAuthContext.Provider value={value}>{children}</ScopedAuthContext.Provider>;
}

export function useScopedAuth(): ScopedAuthContextValue {
  const ctx = useContext(ScopedAuthContext);
  if (!ctx) {
    throw new Error('useScopedAuth must be used inside <ScopedAuthProvider>.');
  }
  return ctx;
}
