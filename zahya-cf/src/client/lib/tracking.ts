import {
  classifyTrafficSource,
  detectDeviceType,
  extractReferrerHost,
  sanitizeMetaPixelId,
  sanitizeUtmTag,
  type AnalyticsEventType,
  type AnalyticsScope,
} from '../../shared/analytics.ts';

interface StoredAttribution {
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  referrer: string;
  sourceChannel: string;
  igSourceHint: string;
  hasIgToken: boolean;
  isInternalDirectoryReferrer: boolean;
}

const VISITOR_KEY = 'zahya_vid_v1';
const SESSION_KEY = 'zahya_sid_v1';
const ATTR_KEY = 'zahya_attr_v1';

function safeStorageGet(storage: Storage | undefined, key: string): string {
  try {
    return storage?.getItem(key) || '';
  } catch {
    return '';
  }
}

function safeStorageSet(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore storage block in restricted webviews.
  }
}

let memoryVisitorId = '';
let memorySessionId = '';
let memoryAttr: StoredAttribution | null = null;

export function getOrCreateVisitorId(): string {
  if (memoryVisitorId) return memoryVisitorId;
  const fromLocal = safeStorageGet(typeof window !== 'undefined' ? window.localStorage : undefined, VISITOR_KEY);
  if (fromLocal) {
    memoryVisitorId = fromLocal;
    return fromLocal;
  }
  const created =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? `v_${crypto.randomUUID().replace(/-/g, '')}`
      : `v_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  memoryVisitorId = created;
  safeStorageSet(typeof window !== 'undefined' ? window.localStorage : undefined, VISITOR_KEY, created);
  return created;
}

export function getOrCreateSessionId(): string {
  if (memorySessionId) return memorySessionId;
  const fromSess = safeStorageGet(typeof window !== 'undefined' ? window.sessionStorage : undefined, SESSION_KEY);
  if (fromSess) {
    memorySessionId = fromSess;
    return fromSess;
  }
  const created =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? `s_${crypto.randomUUID().replace(/-/g, '')}`
      : `s_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  memorySessionId = created;
  safeStorageSet(typeof window !== 'undefined' ? window.sessionStorage : undefined, SESSION_KEY, created);
  return created;
}

export function captureOrReadAttribution(): StoredAttribution {
  if (typeof window === 'undefined') {
    return {
      utmSource: '',
      utmMedium: '',
      utmCampaign: '',
      referrer: '',
      sourceChannel: 'direct',
      igSourceHint: '',
      hasIgToken: false,
      isInternalDirectoryReferrer: false,
    };
  }

  const params = new URLSearchParams(window.location.search);
  const utmSource = sanitizeUtmTag(params.get('utm_source'), 64);
  const utmMedium = sanitizeUtmTag(params.get('utm_medium'), 64);
  const utmCampaign = sanitizeUtmTag(params.get('utm_campaign'), 64);
  const igSourceHint = sanitizeUtmTag(params.get('ig_src') || params.get('src'), 24);
  const hasIgToken = Boolean(params.get('ig_t')?.trim());
  const referrer = (typeof document !== 'undefined' ? document.referrer : '') || '';
  const refHost = extractReferrerHost(referrer);
  const isInternalDirectory =
    Boolean(referrer) &&
    refHost.endsWith(window.location.hostname.toLowerCase().replace(/^www\./, '')) &&
    new URL(referrer, window.location.origin).pathname === '/';

  const existingRaw = safeStorageGet(window.sessionStorage, ATTR_KEY);
  let stored: StoredAttribution | null = memoryAttr;
  if (!stored && existingRaw) {
    try {
      stored = JSON.parse(existingRaw) as StoredAttribution;
    } catch {
      stored = null;
    }
  }

  const incomingHasSignal = Boolean(utmSource || utmMedium || utmCampaign || hasIgToken || igSourceHint);
  if (!stored || incomingHasSignal) {
    const channel = classifyTrafficSource({
      utmSource: utmSource || stored?.utmSource,
      utmMedium: utmMedium || stored?.utmMedium,
      referrerHost: refHost || extractReferrerHost(stored?.referrer),
      hasIgToken: hasIgToken || Boolean(stored?.hasIgToken),
      igSourceHint: igSourceHint || stored?.igSourceHint,
      isInternalDirectoryReferrer: isInternalDirectory || Boolean(stored?.isInternalDirectoryReferrer),
    });
    const next: StoredAttribution = {
      utmSource: utmSource || stored?.utmSource || '',
      utmMedium: utmMedium || stored?.utmMedium || '',
      utmCampaign: utmCampaign || stored?.utmCampaign || '',
      referrer: referrer || stored?.referrer || '',
      sourceChannel: channel,
      igSourceHint: igSourceHint || stored?.igSourceHint || '',
      hasIgToken: hasIgToken || Boolean(stored?.hasIgToken),
      isInternalDirectoryReferrer: isInternalDirectory || Boolean(stored?.isInternalDirectoryReferrer),
    };
    memoryAttr = next;
    safeStorageSet(window.sessionStorage, ATTR_KEY, JSON.stringify(next));
    return next;
  }

  memoryAttr = stored;
  return stored;
}

interface ActivePageState {
  storeSlug: string;
  scope: AnalyticsScope;
  pagePath: string;
  startedAtMs: number;
  lastStepName: string;
  maxScrollPct: number;
  exitSentForPath: boolean;
}

const activePage: ActivePageState = {
  storeSlug: '',
  scope: 'platform',
  pagePath: '/',
  startedAtMs: Date.now(),
  lastStepName: 'home_view',
  maxScrollPct: 0,
  exitSentForPath: false,
};

let lifecycleBound = false;

function computeCurrentScrollPct(): number {
  if (typeof document === 'undefined' || typeof window === 'undefined') return 0;
  const doc = document.documentElement;
  const scrollTop = window.scrollY || doc.scrollTop || 0;
  const totalHeight = Math.max(1, doc.scrollHeight - window.innerHeight);
  return Math.max(0, Math.min(100, Math.round((scrollTop / totalHeight) * 100)));
}

function sendBeaconBatch(events: Array<Record<string, unknown>>, preferBeacon = false): void {
  if (typeof window === 'undefined' || events.length === 0) return;
  const body = JSON.stringify({ events });
  if (preferBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/track', blob)) return;
    } catch {
      // Fallback to keepalive fetch below.
    }
  }
  void fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}

function flushExitIfPending(): void {
  if (activePage.exitSentForPath) return;
  activePage.exitSentForPath = true;
  const attr = captureOrReadAttribution();
  const scrollNow = Math.max(activePage.maxScrollPct, computeCurrentScrollPct());
  sendBeaconBatch(
    [
      {
        sessionId: getOrCreateSessionId(),
        visitorId: getOrCreateVisitorId(),
        storeSlug: activePage.storeSlug,
        scope: activePage.scope,
        eventType: 'page_exit',
        stepName: activePage.lastStepName,
        pagePath: activePage.pagePath,
        sourceChannel: attr.sourceChannel,
        utmSource: attr.utmSource,
        utmMedium: attr.utmMedium,
        utmCampaign: attr.utmCampaign,
        referrer: attr.referrer,
        hasIgToken: attr.hasIgToken,
        igSourceHint: attr.igSourceHint,
        isInternalDirectoryReferrer: attr.isInternalDirectoryReferrer,
        deviceType: detectDeviceType(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
        durationMs: Math.max(0, Date.now() - activePage.startedAtMs),
        scrollPct: scrollNow,
        timestamp: new Date().toISOString(),
      },
    ],
    true,
  );
}

function ensureLifecycleListeners(): void {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;
  window.addEventListener(
    'scroll',
    () => {
      activePage.maxScrollPct = Math.max(activePage.maxScrollPct, computeCurrentScrollPct());
    },
    { passive: true },
  );
  window.addEventListener('pagehide', () => flushExitIfPending());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushExitIfPending();
  });
}

export function trackZahyaEvent(params: {
  eventType: AnalyticsEventType;
  stepName?: string;
  storeSlug?: string;
  scope?: AnalyticsScope;
  targetId?: string;
  targetLabel?: string;
  pagePath?: string;
  meta?: Record<string, unknown>;
}): void {
  if (typeof window === 'undefined') return;
  ensureLifecycleListeners();
  const attr = captureOrReadAttribution();
  if (params.stepName) {
    activePage.lastStepName = params.stepName;
  }
  const pagePath =
    params.pagePath || `${window.location.pathname || '/'}${window.location.search ? window.location.search.slice(0, 80) : ''}`;
  const storeSlug = params.storeSlug ?? activePage.storeSlug;
  const scope = params.scope ?? activePage.scope;

  sendBeaconBatch([
    {
      sessionId: getOrCreateSessionId(),
      visitorId: getOrCreateVisitorId(),
      storeSlug,
      scope,
      eventType: params.eventType,
      stepName: params.stepName || activePage.lastStepName,
      pagePath,
      targetId: params.targetId || '',
      targetLabel: params.targetLabel || '',
      sourceChannel: attr.sourceChannel,
      utmSource: attr.utmSource,
      utmMedium: attr.utmMedium,
      utmCampaign: attr.utmCampaign,
      referrer: attr.referrer,
      hasIgToken: attr.hasIgToken,
      igSourceHint: attr.igSourceHint,
      isInternalDirectoryReferrer: attr.isInternalDirectoryReferrer,
      deviceType: detectDeviceType(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
      durationMs: Math.max(0, Date.now() - activePage.startedAtMs),
      scrollPct: Math.max(activePage.maxScrollPct, computeCurrentScrollPct()),
      meta: params.meta || {},
      timestamp: new Date().toISOString(),
    },
  ]);
}

export function beginTrackedPage(params: {
  storeSlug?: string;
  scope: AnalyticsScope;
  stepName: string;
  eventType?: AnalyticsEventType;
  targetLabel?: string;
}): void {
  if (typeof window === 'undefined') return;
  ensureLifecycleListeners();
  activePage.storeSlug = params.storeSlug || '';
  activePage.scope = params.scope;
  activePage.pagePath = window.location.pathname || '/';
  activePage.startedAtMs = Date.now();
  activePage.lastStepName = params.stepName;
  activePage.maxScrollPct = 0;
  activePage.exitSentForPath = false;

  trackZahyaEvent({
    eventType: params.eventType || 'page_view',
    stepName: params.stepName,
    storeSlug: params.storeSlug || '',
    scope: params.scope,
    targetLabel: params.targetLabel || '',
  });
}

// Optional Store Meta Pixel Integration (strict numeric Pixel ID only; runs only on Pro storefronts)
declare global {
  interface Window {
    fbq?: ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue?: unknown[] };
    _fbq?: unknown;
  }
}

const initializedMetaPixels = new Set<string>();

export function syncStoreMetaPixel(rawPixelId: string | undefined | null, isProActive: boolean): string {
  if (typeof window === 'undefined' || !isProActive) return '';
  const check = sanitizeMetaPixelId(rawPixelId);
  if (!check.ok || !check.value) return '';
  const pixelId = check.value;

  if (!window.fbq) {
    const fbqQueue: unknown[] = [];
    const fbqShim: NonNullable<Window['fbq']> = Object.assign(
      function (...args: unknown[]) {
        if (fbqShim.callMethod) {
          fbqShim.callMethod(...args);
        } else {
          fbqShim.queue?.push(args);
        }
      },
      { queue: fbqQueue },
    );
    window.fbq = fbqShim;
    if (!window._fbq) window._fbq = fbqShim;

    const existingScript = document.getElementById('zahya-meta-pixel-script');
    if (!existingScript) {
      const s = document.createElement('script');
      s.id = 'zahya-meta-pixel-script';
      s.async = true;
      s.src = 'https://connect.facebook.net/en_US/fbevents.js';
      document.head.appendChild(s);
    }
  }

  if (!initializedMetaPixels.has(pixelId)) {
    initializedMetaPixels.add(pixelId);
    window.fbq?.('init', pixelId);
  }
  window.fbq?.('track', 'PageView');
  return pixelId;
}

export function trackStoreMetaPixelEvent(
  rawPixelId: string | undefined | null,
  isProActive: boolean,
  eventName: 'ViewContent' | 'InitiateCheckout' | 'Purchase',
  params?: Record<string, unknown>,
): void {
  if (typeof window === 'undefined' || !isProActive || !window.fbq) return;
  const check = sanitizeMetaPixelId(rawPixelId);
  if (!check.ok || !check.value) return;
  window.fbq('track', eventName, params || {});
}
