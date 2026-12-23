import { ALL_STORE_PERMISSIONS } from '../shared/staffAllocation.ts';
import type { StorePermission, StoreRole } from '../shared/types.ts';
import {
  mapStoreRoleRow,
  mapStoreTeamRow,
  type ProviderRow,
  type StoreRoleRow,
  type StoreTeamRow,
} from './db.ts';

export const DEFAULT_CLERK_ISSUER = 'https://full-pony-4810.clerk.accounts.dev';

interface JwkWithKid extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

interface JwksCacheEntry {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

export interface VerifiedClerkIdentity {
  clerkUserId: string;
  email: string;
  audience: string | string[] | undefined;
  scopes: string[];
}

const JWKS_TTL_MS = 5 * 60_000;
const USERINFO_TTL_MS = 60_000;

const jwksCache = new Map<string, JwksCacheEntry>();
const userInfoEmailCache = new Map<string, { email: string; expiresAt: number }>();

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function extractBearerToken(request: Request): string {
  const auth = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1].trim() : '';
}

export function normalizeIssuer(raw?: string): string {
  return (raw || DEFAULT_CLERK_ISSUER).trim().replace(/\/+$/, '');
}

async function fetchJwksKeys(issuer: string, forceRefresh = false): Promise<Map<string, CryptoKey>> {
  const now = Date.now();
  const cached = jwksCache.get(issuer);
  if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }

  const res = await fetch(`${issuer}/.well-known/jwks.json`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Unable to load Clerk JWKS (${res.status}).`);
  }
  const body = (await res.json()) as { keys?: JwkWithKid[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    try {
      const cryptoKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      keys.set(jwk.kid, cryptoKey);
    } catch {
      // Skip unsupported JWKs cleanly.
    }
  }
  jwksCache.set(issuer, { keys, fetchedAt: now });
  return keys;
}

function matchesAudience(claim: unknown, requiredAudience: string): boolean {
  const target = requiredAudience.replace(/\/+$/, '');
  if (typeof claim === 'string') return claim.replace(/\/+$/, '') === target;
  if (Array.isArray(claim)) return claim.some((item) => typeof item === 'string' && item.replace(/\/+$/, '') === target);
  return false;
}

export async function verifyClerkJwt(
  token: string,
  options: { issuer?: string; requiredAudience?: string },
): Promise<VerifiedClerkIdentity | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64))) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || !header.kid) return null;
  const issuer = normalizeIssuer(options.issuer);
  const payloadIss = typeof payload.iss === 'string' ? payload.iss.replace(/\/+$/, '') : '';
  if (payloadIss !== issuer) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp < nowSec - 10) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 10) return null;
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) return null;

  if (options.requiredAudience && !matchesAudience(payload.aud, options.requiredAudience)) {
    return null;
  }

  let keys = await fetchJwksKeys(issuer);
  let verifyKey = keys.get(header.kid);
  if (!verifyKey) {
    keys = await fetchJwksKeys(issuer, true);
    verifyKey = keys.get(header.kid);
  }
  if (!verifyKey) return null;

  const signedBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigBytes = base64UrlToBytes(sigB64);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', verifyKey, sigBytes, signedBytes);
  if (!valid) return null;

  const emailRaw =
    typeof payload.email === 'string'
      ? payload.email
      : typeof payload.primary_email === 'string'
        ? payload.primary_email
        : '';

  const scopeRaw = typeof payload.scope === 'string' ? payload.scope : '';
  return {
    clerkUserId: payload.sub.trim(),
    email: emailRaw.trim().toLowerCase(),
    audience: payload.aud as string | string[] | undefined,
    scopes: scopeRaw ? scopeRaw.split(/\s+/).filter(Boolean) : [],
  };
}

async function fetchEmailFromUserInfo(token: string, issuer: string): Promise<string> {
  const now = Date.now();
  const cached = userInfoEmailCache.get(token);
  if (cached && cached.expiresAt > now) {
    return cached.email;
  }

  try {
    const res = await fetch(`${issuer}/oauth/userinfo`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!res.ok) return '';
    const data = (await res.json()) as { email?: string; email_verified?: boolean };
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    if (email) {
      userInfoEmailCache.set(token, { email, expiresAt: now + USERINFO_TTL_MS });
      if (userInfoEmailCache.size > 100) {
        const firstKey = userInfoEmailCache.keys().next().value;
        if (firstKey) userInfoEmailCache.delete(firstKey);
      }
    }
    return email;
  } catch {
    return '';
  }
}

export async function verifyClerkRequest(
  request: Request,
  env: { CLERK_ISSUER?: string },
  options: { requiredAudience?: string; resolveEmailViaUserInfo?: boolean } = {},
): Promise<VerifiedClerkIdentity | null> {
  const token = extractBearerToken(request);
  if (!token) return null;

  const issuer = normalizeIssuer(env.CLERK_ISSUER);
  const identity = await verifyClerkJwt(token, {
    issuer,
    requiredAudience: options.requiredAudience,
  });
  if (!identity) return null;

  if (!identity.email && options.resolveEmailViaUserInfo) {
    identity.email = await fetchEmailFromUserInfo(token, issuer);
  }
  return identity;
}

export interface AuthedProviderResult {
  provider: ProviderRow | null;
  clerkUserId: string;
  email: string;
  authSource: 'clerk' | 'none';
  accessType: 'owner' | 'team' | 'none';
  teamMember: StoreTeamRow | null;
  roleName: string;
  permissions: StorePermission[];
}

export function hasStorePermission(
  auth: Pick<AuthedProviderResult, 'accessType' | 'permissions'>,
  required: StorePermission,
): boolean {
  if (auth.accessType === 'owner') return true;
  if (auth.accessType !== 'team') return false;
  return auth.permissions.includes(required);
}

export async function resolveAuthedProviderFromRequest(
  request: Request,
  env: { DB: D1Database; AUTH_SECRET?: string; CLERK_ISSUER?: string },
  options: {
    requiredAudience?: string;
    resolveEmailViaUserInfo?: boolean;
  } = {},
): Promise<AuthedProviderResult> {
  const clerk = await verifyClerkRequest(request, env, {
    requiredAudience: options.requiredAudience,
    resolveEmailViaUserInfo: options.resolveEmailViaUserInfo,
  });

  if (clerk) {
    let provider = await env.DB.prepare('SELECT * FROM providers WHERE clerk_user_id = ? LIMIT 1')
      .bind(clerk.clerkUserId)
      .first<ProviderRow>();

    if (!provider && clerk.email) {
      const emailMatch = await env.DB.prepare(
        "SELECT * FROM providers WHERE LOWER(email) = ? AND (clerk_user_id IS NULL OR clerk_user_id = '') LIMIT 1",
      )
        .bind(clerk.email)
        .first<ProviderRow>();
      if (emailMatch) {
        await env.DB.prepare('UPDATE providers SET clerk_user_id = ? WHERE id = ?')
          .bind(clerk.clerkUserId, emailMatch.id)
          .run();
        provider = { ...emailMatch, clerk_user_id: clerk.clerkUserId };
      }
    }

    if (provider) {
      return {
        provider,
        clerkUserId: clerk.clerkUserId,
        email: clerk.email || provider.email,
        authSource: 'clerk',
        accessType: 'owner',
        teamMember: null,
        roleName: 'Owner',
        permissions: [...ALL_STORE_PERMISSIONS],
      };
    }

    // Check invited/active team members via Clerk ID or verified email.
    let member = await env.DB.prepare(
      'SELECT * FROM store_team WHERE clerk_user_id = ? AND is_active = 1 LIMIT 1',
    )
      .bind(clerk.clerkUserId)
      .first<StoreTeamRow>();

    if (!member) {
      let resolvedEmail = clerk.email;
      if (!resolvedEmail) {
        const bearer = extractBearerToken(request);
        if (bearer) {
          resolvedEmail = await fetchEmailFromUserInfo(bearer, normalizeIssuer(env.CLERK_ISSUER));
        }
      }
      if (resolvedEmail) {
        const invited = await env.DB.prepare(
          "SELECT * FROM store_team WHERE LOWER(email) = ? AND is_active = 1 AND (clerk_user_id IS NULL OR clerk_user_id = '' OR clerk_user_id = ?) LIMIT 1",
        )
          .bind(resolvedEmail, clerk.clerkUserId)
          .first<StoreTeamRow>();
        if (invited) {
          const joinedAt = invited.joined_at || new Date().toISOString();
          await env.DB.prepare(
            'UPDATE store_team SET clerk_user_id = ?, joined_at = ? WHERE id = ?',
          )
            .bind(clerk.clerkUserId, joinedAt, invited.id)
            .run();
          member = { ...invited, clerk_user_id: clerk.clerkUserId, joined_at: joinedAt };
          clerk.email = resolvedEmail;
        }
      }
    }

    if (member) {
      const teamProvider = await env.DB.prepare('SELECT * FROM providers WHERE id = ? LIMIT 1')
        .bind(member.provider_id)
        .first<ProviderRow>();
      if (teamProvider) {
        const roleMap = new Map<string, StoreRole>();
        if (member.role_id) {
          const roleRow = await env.DB.prepare(
            'SELECT * FROM store_roles WHERE id = ? AND provider_id = ? LIMIT 1',
          )
            .bind(member.role_id, teamProvider.id)
            .first<StoreRoleRow>();
          if (roleRow) {
            roleMap.set(roleRow.id, mapStoreRoleRow(roleRow));
          }
        }
        const mappedMember = mapStoreTeamRow(member, roleMap);
        return {
          provider: teamProvider,
          clerkUserId: clerk.clerkUserId,
          email: clerk.email || mappedMember.email,
          authSource: 'clerk',
          accessType: 'team',
          teamMember: member,
          roleName: mappedMember.roleName,
          permissions: mappedMember.permissions,
        };
      }
    }

    return {
      provider: null,
      clerkUserId: clerk.clerkUserId,
      email: clerk.email,
      authSource: 'clerk',
      accessType: 'none',
      teamMember: null,
      roleName: '',
      permissions: [],
    };
  }

  return {
    provider: null,
    clerkUserId: '',
    email: '',
    authSource: 'none',
    accessType: 'none',
    teamMember: null,
    roleName: '',
    permissions: [],
  };
}
