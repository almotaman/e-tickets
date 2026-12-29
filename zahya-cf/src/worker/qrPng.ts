// @ts-expect-error -- import pure-JS core encoder directly so Worker bundle excludes Node pngjs/zlib/stream
import QRCodeCore from 'qrcode/lib/core/qrcode.js';
import type QRCodeTypes from 'qrcode';

const QRCode = QRCodeCore as unknown as typeof QRCodeTypes;

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function makePngChunk(typeAscii: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  writeU32BE(out, 0, payload.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = typeAscii.charCodeAt(i);
  }
  out.set(payload, 8);
  const crcInput = out.subarray(4, 8 + payload.length);
  writeU32BE(out, 8 + payload.length, crc32(crcInput));
  return out;
}

/**
 * Wraps raw filtered scanlines into a valid RFC 1950 zlib stream using
 * uncompressed DEFLATE stored blocks (0x00 / 0x01) — works synchronously
 * in Cloudflare Workers and Node without external zlib/canvas binaries.
 */
function wrapZlibUncompressed(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const totalLen = 2 + raw.length + blockCount * 5 + 4;
  const out = new Uint8Array(totalLen);
  let pos = 0;

  // Zlib header: CMF=0x78 (32K window, deflate), FLG=0x01 (FCHECK makes 0x7801 % 31 === 0)
  out[pos++] = 0x78;
  out[pos++] = 0x01;

  for (let b = 0; b < blockCount; b++) {
    const start = b * maxBlock;
    const end = Math.min(raw.length, start + maxBlock);
    const len = end - start;
    const isFinal = b === blockCount - 1 ? 1 : 0;
    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(start, end), pos);
      pos += len;
    }
  }

  writeU32BE(out, pos, adler32(raw));
  return out;
}

function assemblePng(
  width: number,
  height: number,
  colorType: 0 | 2 | 6,
  scanlines: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = colorType; // 0 = grayscale, 2 = RGB, 6 = RGBA
  ihdr[10] = 0; // compression method
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace none

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', wrapZlibUncompressed(scanlines));
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let off = 0;
  out.set(PNG_SIGNATURE, off);
  off += PNG_SIGNATURE.length;
  out.set(ihdrChunk, off);
  off += ihdrChunk.length;
  out.set(idatChunk, off);
  off += idatChunk.length;
  out.set(iendChunk, off);
  return out;
}

/**
 * Renders a crisp high-contrast PNG QR code for a check-in URL directly inside Cloudflare Workers.
 */
export function encodeQrCheckInPngBytes(
  payloadText: string,
  modulePx = 10,
  quietModules = 4,
): Uint8Array {
  const qr = QRCode.create(payloadText, { errorCorrectionLevel: 'M' });
  const modules = qr.modules;
  const modCount = modules.size;
  const totalMods = modCount + quietModules * 2;
  const pxScale = Math.max(4, Math.min(16, Math.round(modulePx)));
  const sizePx = totalMods * pxScale;
  const rowStride = 1 + sizePx; // 1 filter byte + 8-bit grayscale pixels
  const raw = new Uint8Array(rowStride * sizePx);
  raw.fill(255); // White canvas default (quiet zones & light modules)

  for (let yMod = 0; yMod < modCount; yMod++) {
    const baseY = (yMod + quietModules) * pxScale;
    for (let xMod = 0; xMod < modCount; xMod++) {
      const isDark = Boolean(modules.get(yMod, xMod));
      if (!isDark) continue;
      const baseX = (xMod + quietModules) * pxScale;
      for (let dy = 0; dy < pxScale; dy++) {
        const rowOff = (baseY + dy) * rowStride;
        raw[rowOff] = 0; // filter = None
        raw.fill(17, rowOff + 1 + baseX, rowOff + 1 + baseX + pxScale);
      }
    }
  }
  // Ensure every row's leading filter byte is 0
  for (let y = 0; y < sizePx; y++) {
    raw[y * rowStride] = 0;
  }

  return assemblePng(sizePx, sizePx, 0, raw);
}

/**
 * Builds a clean branded RGB PNG placeholder card when an offer or service has no custom photo yet
 * (WhatsApp Cloud API carousels require a valid image link on every card).
 */
export function encodeServicePlaceholderPngBytes(accentHex = '#8b5e68'): Uint8Array {
  const clean = /^#[0-9a-fA-F]{6}$/.test(accentHex.trim()) ? accentHex.trim() : '#8b5e68';
  const ar = Number.parseInt(clean.slice(1, 3), 16);
  const ag = Number.parseInt(clean.slice(3, 5), 16);
  const ab = Number.parseInt(clean.slice(5, 7), 16);

  const width = 400;
  const height = 240;
  const rowStride = 1 + width * 3;
  const raw = new Uint8Array(rowStride * height);

  const bgR = Math.round(248 * 0.85 + ar * 0.15);
  const bgG = Math.round(244 * 0.85 + ag * 0.15);
  const bgB = Math.round(242 * 0.85 + ab * 0.15);

  const cx = width / 2;
  const cy = height / 2;
  const ringOuter = 54;
  const ringInner = 46;

  for (let y = 0; y < height; y++) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0;
    const isBorder = y < 10 || y >= height - 10;
    for (let x = 0; x < width; x++) {
      const pOff = rowOff + 1 + x * 3;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const isColBorder = x < 10 || x >= width - 10;
      if (isBorder || isColBorder || (dist <= ringOuter && dist >= ringInner) || dist <= 18) {
        raw[pOff] = ar;
        raw[pOff + 1] = ag;
        raw[pOff + 2] = ab;
      } else {
        raw[pOff] = bgR;
        raw[pOff + 1] = bgG;
        raw[pOff + 2] = bgB;
      }
    }
  }

  return assemblePng(width, height, 2, raw);
}
