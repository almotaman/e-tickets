export interface IgBookingTokenPayload {
  v: 1;
  s: string;
  u: string;
  t: string;
  a: string;
  ch?: 'instagram' | 'whatsapp';
  un?: string;
  n?: string;
  exp: number;
}

const DEFAULT_IG_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): Uint8Array | null {
  const clean = value.trim();
  if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean)) return null;
  try {
    const padLen = (4 - (clean.length % 4)) % 4;
    const base64 = clean.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (i < a.length ? a[i] : 0) ^ (i < b.length ? b[i] : 0);
  }
  return diff === 0;
}

async function computeHmacBytes(data: string, secret: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(secret);
  const dataBytes = enc.encode(data);
  const keyBuf = keyBytes.buffer.slice(keyBytes.byteOffset, keyBytes.byteOffset + keyBytes.byteLength) as ArrayBuffer;
  const dataBuf = dataBytes.buffer.slice(dataBytes.byteOffset, dataBytes.byteOffset + dataBytes.byteLength) as ArrayBuffer;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', cryptoKey, dataBuf);
  return new Uint8Array(sigBuf);
}

export function pickIgTokenSecrets(...candidates: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of candidates) {
    const clean = String(raw ?? '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export async function signIgBookingContextToken(
  input: {
    storeSlug: string;
    senderId: string;
    threadId?: string;
    accountId: string;
    channel?: 'instagram' | 'whatsapp';
    senderUsername?: string;
    senderName?: string;
  },
  secret: string,
  nowMs = Date.now(),
  ttlMs = DEFAULT_IG_TOKEN_TTL_MS,
): Promise<string> {
  const cleanSecret = secret.trim();
  const cleanSlug = input.storeSlug.trim().toLowerCase();
  const cleanSender = input.senderId.trim();
  const cleanThread = (input.threadId ?? '').trim();
  const cleanAccount = input.accountId.trim();
  if (!cleanSecret || !cleanSlug || !cleanSender || !cleanAccount) {
    return '';
  }

  const payload: IgBookingTokenPayload = {
    v: 1,
    s: cleanSlug,
    u: cleanSender,
    t: cleanThread,
    a: cleanAccount,
    ...(input.channel === 'whatsapp' ? { ch: 'whatsapp' as const } : {}),
    ...(input.senderUsername?.trim()
      ? { un: input.senderUsername.trim().replace(/^@+/, '').slice(0, 64) }
      : {}),
    ...(input.senderName?.trim() ? { n: input.senderName.trim().slice(0, 80) } : {}),
    exp: nowMs + Math.max(60_000, ttlMs),
  };

  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigBytes = await computeHmacBytes(payloadB64, cleanSecret);
  return `${payloadB64}.${toBase64Url(sigBytes)}`;
}

export async function verifyIgBookingContextToken(
  token: string,
  secrets: string | Array<string | undefined | null>,
  opts?: { expectedStoreSlug?: string | string[]; nowMs?: number },
): Promise<IgBookingTokenPayload | null> {
  const cleanToken = token.trim();
  if (!cleanToken || cleanToken.length > 2048) return null;
  const parts = cleanToken.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const sigBytes = fromBase64Url(sigB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !payloadBytes) return null;

  const secretList = Array.isArray(secrets) ? pickIgTokenSecrets(...secrets) : pickIgTokenSecrets(secrets);
  if (secretList.length === 0) return null;

  let verifiedSig = false;
  for (const secret of secretList) {
    const expectedSig = await computeHmacBytes(payloadB64, secret);
    if (timingSafeEqual(sigBytes, expectedSig)) {
      verifiedSig = true;
      break;
    }
  }
  if (!verifiedSig) return null;

  let parsed: Partial<IgBookingTokenPayload>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<IgBookingTokenPayload>;
  } catch {
    return null;
  }

  if (
    parsed.v !== 1 ||
    typeof parsed.s !== 'string' ||
    !parsed.s.trim() ||
    typeof parsed.u !== 'string' ||
    !parsed.u.trim() ||
    typeof parsed.t !== 'string' ||
    typeof parsed.a !== 'string' ||
    !parsed.a.trim() ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.exp)
  ) {
    return null;
  }

  const nowMs = opts?.nowMs ?? Date.now();
  if (parsed.exp <= nowMs) return null;

  const tokenSlug = parsed.s.trim().toLowerCase();
  if (opts?.expectedStoreSlug) {
    const allowed = Array.isArray(opts.expectedStoreSlug)
      ? opts.expectedStoreSlug.map((s) => s.trim().toLowerCase()).filter(Boolean)
      : [opts.expectedStoreSlug.trim().toLowerCase()].filter(Boolean);
    if (allowed.length > 0 && !allowed.includes(tokenSlug)) {
      return null;
    }
  }

  return {
    v: 1,
    s: parsed.s.trim().toLowerCase(),
    u: parsed.u.trim(),
    t: parsed.t.trim(),
    a: parsed.a.trim(),
    ...(parsed.ch === 'whatsapp' ? { ch: 'whatsapp' as const } : {}),
    ...(typeof parsed.un === 'string' && parsed.un.trim()
      ? { un: parsed.un.trim().replace(/^@+/, '').slice(0, 64) }
      : {}),
    ...(typeof parsed.n === 'string' && parsed.n.trim() ? { n: parsed.n.trim().slice(0, 80) } : {}),
    exp: parsed.exp,
  };
}

export function buildStorefrontIgBookingUrl(
  origin: string,
  storeSlug: string,
  opts?: { serviceId?: string; openDrawer?: boolean; igToken?: string; channel?: 'instagram' | 'whatsapp' },
): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  const cleanSlug = storeSlug.trim().toLowerCase();
  if (!cleanOrigin || !cleanSlug) return '';
  const params = new URLSearchParams();
  if (opts?.serviceId?.trim()) {
    params.set('svc', opts.serviceId.trim());
  }
  if (opts?.openDrawer !== false) {
    params.set('open', '1');
  }
  if (opts?.igToken?.trim()) {
    params.set('ig_t', opts.igToken.trim());
  }
  if (opts?.channel === 'whatsapp') {
    params.set('dm_ch', 'whatsapp');
  }
  const qs = params.toString();
  return `${cleanOrigin}/${encodeURIComponent(cleanSlug)}${qs ? `?${qs}` : ''}`;
}
