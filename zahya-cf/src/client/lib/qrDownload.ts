import QRCode from 'qrcode';
import {
  buildQrPassFilename,
  resolveQrSaveStrategy,
  type QrSaveStrategy,
} from '../../shared/passUi.ts';

export interface PreparedQrPassAsset {
  blob: Blob;
  file: File;
  dataUrl: string;
  filename: string;
}

export interface QrSaveResult {
  mode: QrSaveStrategy;
  cancelled: boolean;
}

export function triggerAnchorDownload(blobOrDataUrl: Blob | string, filename: string): void {
  const isBlob = typeof blobOrDataUrl !== 'string';
  const url = isBlob ? URL.createObjectURL(blobOrDataUrl) : blobOrDataUrl;
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (isBlob) {
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, base64] = dataUrl.split(',');
  const mimeMatch = /data:([^;]+)/i.exec(meta || '');
  const mime = mimeMatch?.[1] || 'image/png';
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Renders a crisp high-contrast white-padded QR pass PNG (with booking metadata footer)
 * into a reusable Blob/File/dataUrl so Photos / Share Sheet triggers stay synchronous inside
 * the user's tap gesture on iOS Safari.
 */
export async function buildQrPassAsset(opts: {
  value: string;
  storeName?: string;
  serviceSummary?: string;
  dateTimeLine?: string;
  qrToken?: string;
}): Promise<PreparedQrPassAsset> {
  const filename = buildQrPassFilename(opts.qrToken || opts.value, opts.storeName);

  try {
    const qrCanvas = document.createElement('canvas');
    await QRCode.toCanvas(qrCanvas, opts.value, {
      width: 520,
      margin: 3,
      errorCorrectionLevel: 'M',
      color: { dark: '#181412', light: '#ffffff' },
    });

    const lines = [opts.storeName, opts.serviceSummary, opts.dateTimeLine, opts.qrToken]
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .slice(0, 4);

    const cardWidth = 620;
    const qrDrawSize = 500;
    const footerHeight = lines.length > 0 ? 34 + lines.length * 26 : 24;
    const cardHeight = 40 + qrDrawSize + footerHeight;

    const card = document.createElement('canvas');
    card.width = cardWidth;
    card.height = cardHeight;
    const ctx = card.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cardWidth, cardHeight);

      ctx.strokeStyle = '#e7e5e4';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 10, cardWidth - 20, cardHeight - 20);

      const qrX = Math.round((cardWidth - qrDrawSize) / 2);
      ctx.drawImage(qrCanvas, qrX, 34, qrDrawSize, qrDrawSize);

      let y = 34 + qrDrawSize + 24;
      ctx.textAlign = 'center';
      lines.forEach((line, idx) => {
        ctx.fillStyle = idx === 0 ? '#181412' : idx === lines.length - 1 ? '#57534e' : '#44403c';
        ctx.font =
          idx === lines.length - 1 && opts.qrToken && line === opts.qrToken
            ? '600 15px monospace'
            : idx === 0
              ? '700 20px sans-serif'
              : '500 16px sans-serif';
        const clipped = line.length > 48 ? `${line.slice(0, 45)}…` : line;
        ctx.fillText(clipped, cardWidth / 2, y);
        y += 26;
      });

      const dataUrl = card.toDataURL('image/png');
      const blob = await new Promise<Blob>((resolve) => {
        card.toBlob((b) => resolve(b || dataUrlToBlob(dataUrl)), 'image/png');
      });
      const file = new File([blob], filename, { type: 'image/png' });
      return { blob, file, dataUrl, filename };
    }
  } catch {
    // Fallback to raw PNG QR data URL below
  }

  const dataUrl = await QRCode.toDataURL(opts.value, { width: 520, margin: 3 });
  const blob = dataUrlToBlob(dataUrl);
  const file = new File([blob], filename, { type: 'image/png' });
  return { blob, file, dataUrl, filename };
}

export function canUseShareFiles(file: File): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  if (typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * Saves a prepared QR pass asset using platform-appropriate destination so mobile users
 * save directly to Photos / Gallery instead of Apple Files.
 */
export async function savePreparedQrPassAsset(
  asset: PreparedQrPassAsset,
  shareTitle?: string,
): Promise<QrSaveResult> {
  const strategy = resolveQrSaveStrategy({
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
    canShareFiles: canUseShareFiles(asset.file),
  });

  if (strategy === 'ios_share_sheet') {
    try {
      await navigator.share({
        files: [asset.file],
        title: shareTitle || 'Zahya QR Check-in Pass',
      });
      return { mode: 'ios_share_sheet', cancelled: false };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { mode: 'ios_share_sheet', cancelled: true };
      }
      // Fall back to direct Photos hold-to-save modal instead of dumping into Apple Files
      return { mode: 'image_hold_modal', cancelled: false };
    }
  }

  if (strategy === 'image_hold_modal') {
    return { mode: 'image_hold_modal', cancelled: false };
  }

  triggerAnchorDownload(asset.blob, asset.filename);
  return { mode: 'anchor_download', cancelled: false };
}
