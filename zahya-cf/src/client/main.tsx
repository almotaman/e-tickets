import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClerkProvider } from '@clerk/react';
import { resolveAuthScope, selectInitialSessionForScope } from '../shared/authScope.ts';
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
        try {
          storage = window.localStorage;
        } catch {
          storage = null;
        }
        return selectInitialSessionForScope(scope, client.signedInSessions, storage);
      }}
    >
      <App />
    </ClerkProvider>
  </StrictMode>,
);
