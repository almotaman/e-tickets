/**
 * Shared client pass UI & sign-up prompt helpers (framework-agnostic for fast unit tests).
 */

export function buildQrPassFilename(qrToken: string, storeName?: string): string {
  const safeStore = (storeName || 'zahya')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const safeToken = (qrToken || 'pass')
    .replace(/[^a-zA-Z0-9_-]+/g, '')
    .slice(0, 28);
  const prefix = safeStore || 'zahya';
  return `${prefix}-qr-${safeToken || 'pass'}.png`;
}

export function shouldShowGuestQrWarning(auth: { isLoaded: boolean; isSignedIn?: boolean }): boolean {
  return Boolean(auth.isLoaded && !auth.isSignedIn);
}

export function hasClerkAuthCallbackInUrl(search: string, hash: string): boolean {
  const combined = `${search || ''}&${hash || ''}`;
  return /(?:__clerk_status|__clerk_ticket|__clerk_created_session|__clerk_handshake|__clerk_redirect_url)/i.test(
    combined,
  );
}

export function shouldShowSignupPrompt(opts: {
  isLoaded: boolean;
  isSignedIn?: boolean;
  dismissed: boolean;
  hasClerkCallbackParam?: boolean;
  pageReady?: boolean;
}): boolean {
  if (!opts.isLoaded) return false;
  if (opts.isSignedIn) return false;
  if (opts.dismissed) return false;
  if (opts.hasClerkCallbackParam) return false;
  if (opts.pageReady === false) return false;
  return true;
}

export type QrSaveStrategy = 'ios_share_sheet' | 'image_hold_modal' | 'anchor_download';

export function isIosDevice(userAgent: string, maxTouchPoints = 0): boolean {
  const ua = userAgent || '';
  if (/\b(?:iPhone|iPad|iPod)\b/i.test(ua)) return true;
  return /\bMacintosh\b/i.test(ua) && maxTouchPoints > 1;
}

export function resolveQrSaveStrategy(opts: {
  userAgent: string;
  maxTouchPoints?: number;
  canShareFiles: boolean;
}): QrSaveStrategy {
  if (isIosDevice(opts.userAgent, opts.maxTouchPoints ?? 0)) {
    return opts.canShareFiles ? 'ios_share_sheet' : 'image_hold_modal';
  }
  return 'anchor_download';
}
