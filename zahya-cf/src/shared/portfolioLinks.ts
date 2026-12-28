import { getServicePriceLines } from './pricing.ts';
import type { PortfolioItem, Provider, Service } from './types.ts';

export function parsePortfolioServiceIds(
  item: Pick<PortfolioItem, 'serviceId' | 'serviceIds'>,
): string[] {
  const candidates: string[] = [];
  const pushRaw = (raw?: string) => {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (typeof entry === 'string' && entry.trim()) candidates.push(entry.trim());
          }
          return;
        }
      } catch {
        // Fallback to CSV split.
      }
    }
    for (const part of trimmed.split(',')) {
      const clean = part.trim();
      if (clean) candidates.push(clean);
    }
  };
  pushRaw(item.serviceIds);
  pushRaw(item.serviceId);
  return [...new Set(candidates)].slice(0, 10);
}

export function serializePortfolioServiceIds(ids: string[]): {
  serviceId: string;
  serviceIds: string;
} {
  const clean = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, 10);
  if (clean.length === 0) return { serviceId: '', serviceIds: '' };
  return {
    serviceId: clean[0].slice(0, 64),
    serviceIds: clean.join(','),
  };
}

export function resolvePortfolioLinkedServices(
  item: Pick<PortfolioItem, 'serviceId' | 'serviceIds'>,
  services: Service[],
  includeInactive = false,
): Service[] {
  const map = new Map<string, Service>();
  for (const svc of services) {
    if (includeInactive || svc.isActive) map.set(svc.id, svc);
  }
  return parsePortfolioServiceIds(item)
    .map((id) => map.get(id))
    .filter((svc): svc is Service => Boolean(svc));
}

export function hasDisjointPortfolioCurrencies(
  provider: Pick<Provider, 'currencyMode'>,
  services: Service[],
): boolean {
  if (services.length <= 1) return false;
  const firstCurrencies = getServicePriceLines(provider, services[0]).map((l) => l.currency);
  if (firstCurrencies.length === 0) return false;
  return !firstCurrencies.some((ccy) =>
    services.every((s) => getServicePriceLines(provider, s).some((l) => l.currency === ccy)),
  );
}

export function resolveBookablePortfolioServices(
  item: Pick<PortfolioItem, 'serviceId' | 'serviceIds'>,
  services: Service[],
  provider: Pick<Provider, 'currencyMode'>,
): Service[] {
  const linked = resolvePortfolioLinkedServices(item, services, false);
  if (linked.length <= 1 || !hasDisjointPortfolioCurrencies(provider, linked)) {
    return linked;
  }
  const anchorCurrencies = new Set(getServicePriceLines(provider, linked[0]).map((l) => l.currency));
  return linked.filter((svc) =>
    getServicePriceLines(provider, svc).some((l) => anchorCurrencies.has(l.currency)),
  );
}
