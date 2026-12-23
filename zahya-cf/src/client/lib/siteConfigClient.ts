import { DEFAULT_SITE_CONFIG, normalizeSiteConfig } from '../../shared/siteConfig.ts';
import type { SiteConfig } from '../../shared/types.ts';

const SITE_CONFIG_CACHE_KEY = 'zahya_site_config_v1';
const SITE_CONFIG_CHANNEL = 'zahya-site-config';

export function readCachedSiteConfig(): SiteConfig {
  try {
    const raw = window.localStorage.getItem(SITE_CONFIG_CACHE_KEY);
    if (!raw) return { ...DEFAULT_SITE_CONFIG };
    return normalizeSiteConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SITE_CONFIG };
  }
}

export function writeCachedSiteConfig(config: SiteConfig): void {
  try {
    window.localStorage.setItem(SITE_CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors in private mode.
  }
}

export function broadcastSiteConfigChange(): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const bc = new BroadcastChannel(SITE_CONFIG_CHANNEL);
    bc.postMessage({ updatedAt: Date.now() });
    bc.close();
  } catch {
    // Ignore channel errors.
  }
}

export function subscribeSiteConfigChange(onUpdate: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    const bc = new BroadcastChannel(SITE_CONFIG_CHANNEL);
    bc.onmessage = () => onUpdate();
    return () => bc.close();
  } catch {
    return () => {};
  }
}

export function applySiteDocumentMeta(config: SiteConfig): void {
  document.title = config.browserTitle || DEFAULT_SITE_CONFIG.browserTitle;
  if (config.brandLogoUrl) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = config.brandLogoUrl;
  }
}

export async function fetchLiveSiteConfig(): Promise<SiteConfig | null> {
  try {
    const res = await fetch('/api/site-config', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { config?: unknown };
    const normalized = normalizeSiteConfig(data.config);
    writeCachedSiteConfig(normalized);
    return normalized;
  } catch {
    return null;
  }
}
