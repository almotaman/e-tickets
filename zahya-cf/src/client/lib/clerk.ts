import type { GetToken } from '@clerk/shared/types';

/**
 * Public Clerk publishable key for the IDK application (dev instance: full-pony-4810.clerk.accounts.dev).
 * Safe to embed client-side; all privileged verification happens server-side in Worker JWKS checks.
 */
export const CLERK_PUBLISHABLE_KEY =
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ||
  'pk_test_ZnVsbC1wb255LTQ4MTAuY2xlcmsuYWNjb3VudHMuZGV2JA';

/**
 * Executes fetch() and automatically attaches the active Clerk session Bearer JWT when available.
 */
export async function fetchWithClerk(
  input: RequestInfo | URL,
  getToken: GetToken,
  init: RequestInit = {},
): Promise<Response> {
  const token = await getToken().catch(() => null);
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(input, { ...init, headers });
}
