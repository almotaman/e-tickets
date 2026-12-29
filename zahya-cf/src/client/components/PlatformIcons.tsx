import { useId } from 'react';
import type { DmChannelPlatform } from '../../shared/types.ts';

export function InstagramBrandIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  const gradId = `zahya-ig-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-label="Instagram"
      className={`shrink-0 ${className}`}
    >
      <defs>
        <linearGradient id={gradId} x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FD5949" />
          <stop offset="45%" stopColor="#D6249F" />
          <stop offset="100%" stopColor="#285AEB" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill={`url(#${gradId})`} />
      <rect x="5.75" y="5.75" width="12.5" height="12.5" rx="3.75" stroke="#FFFFFF" strokeWidth="1.75" />
      <circle cx="12" cy="12" r="3.1" stroke="#FFFFFF" strokeWidth="1.75" />
      <circle cx="15.8" cy="8.2" r="1.05" fill="#FFFFFF" />
    </svg>
  );
}

export function WhatsAppBrandIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-label="WhatsApp"
      className={`shrink-0 ${className}`}
    >
      <path
        d="M12 2C6.48 2 2 6.38 2 11.79c0 1.98.6 3.82 1.63 5.36L2.4 21.6l4.64-1.2A10.1 10.1 0 0 0 12 21.58c5.52 0 10-4.38 10-9.79C22 6.38 17.52 2 12 2Z"
        fill="#25D366"
      />
      <path
        d="M9.37 7.82c-.2-.44-.41-.45-.6-.46h-.51c-.18 0-.47.07-.72.34-.25.27-.95.92-.95 2.25 0 1.33.97 2.61 1.11 2.79.13.18 1.87 2.98 4.62 4.06 2.28.9 2.75.72 3.24.67.5-.05 1.6-.65 1.82-1.28.23-.63.23-1.17.16-1.28-.07-.12-.25-.18-.52-.31-.27-.14-1.6-.79-1.85-.88-.25-.09-.43-.14-.61.13-.18.27-.7.88-.86 1.06-.16.18-.31.2-.58.07-.27-.14-1.14-.42-2.18-1.33-.81-.71-1.35-1.59-1.51-1.86-.16-.27-.02-.42.12-.55.12-.12.27-.31.41-.47.14-.16.18-.27.27-.45.09-.18.04-.34-.02-.47-.07-.14-.59-1.46-.83-1.99Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

export function ChannelBrandIcon({
  platform,
  size = 16,
  className = '',
}: {
  platform?: DmChannelPlatform;
  size?: number;
  className?: string;
}) {
  return platform === 'whatsapp' ? (
    <WhatsAppBrandIcon size={size} className={className} />
  ) : (
    <InstagramBrandIcon size={size} className={className} />
  );
}

export function ChannelAvatarWithBadge({
  name,
  platform,
  size = 'md',
}: {
  name: string;
  platform?: DmChannelPlatform;
  size?: 'sm' | 'md';
}) {
  const clean = (name || '').trim().replace(/^@+/, '');
  const initials = clean
    ? clean
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => Array.from(w)[0] || '')
        .join('')
        .toUpperCase()
    : platform === 'whatsapp'
      ? 'WA'
      : 'IG';
  const dim = size === 'sm' ? 'h-9 w-9 text-xs' : 'h-11 w-11 text-sm';
  const badgeDim = size === 'sm' ? 15 : 17;
  return (
    <div className="relative shrink-0">
      <div
        className={`grid ${dim} place-items-center rounded-full border border-stone-200 bg-stone-100 font-semibold text-ink`}
      >
        {initials || '?'}
      </div>
      <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-white p-[1.5px] shadow-sm ring-1 ring-stone-200">
        <ChannelBrandIcon platform={platform} size={badgeDim} />
      </span>
    </div>
  );
}
