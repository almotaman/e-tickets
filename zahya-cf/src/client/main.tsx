import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClerkProvider } from '@clerk/react';
import {
  TAB_ATTEMPT_KEY,
  isClerkOAuthCallbackLocation,
  readPendingAuthAttempt,
  resolveAuthScope,
  selectInitialSessionForScope,
} from '../shared/authScope.ts';
import { App } from './App.tsx';
import { CLERK_PUBLISHABLE_KEY } from './lib/clerk.ts';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClerkProvider
      publishableKey={CLERK_PUBLISHABLE_KEY}
      touchSession={false}
      selectInitialSession={(client) => {
        const scope = resolveAuthScope(window.location.pathname);
        let storage: Storage | null = null;
        let sessionStore: Storage | null = null;
        try {
          storage = window.localStorage;
          sessionStore = window.sessionStorage;
        } catch {
          storage = null;
          sessionStore = null;
        }
        const tabAttempt = readPendingAuthAttempt(sessionStore, TAB_ATTEMPT_KEY);
        const hasCallback = isClerkOAuthCallbackLocation(
          window.location.search,
          window.location.hash,
          typeof document !== 'undefined' ? document.referrer : '',
        );
        if (hasCallback && tabAttempt && tabAttempt.scope === scope && tabAttempt.interacted && !tabAttempt.sawSsoCallback) {
          try {
            sessionStore?.setItem(
              TAB_ATTEMPT_KEY,
              JSON.stringify({ ...tabAttempt, sawSsoCallback: true }),
            );
          } catch {
            // Ignore sessionStorage restriction errors cleanly.
          }
        }
        return selectInitialSessionForScope(scope, client.signedInSessions, storage, {
          tabAttempt,
          lastActiveSessionId: client.lastActiveSessionId,
          hasAuthCallbackInUrl: hasCallback,
        });
      }}
    >
      <App />
    </ClerkProvider>
  </StrictMode>,
);
