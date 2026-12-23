export const MAX_MEDIA_BYTES = 512 * 1024;

export function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function isValidImageUrlInput(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (/^\/api\/media\/[A-Za-z0-9_-]{8,64}$/.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function storeUploadedImageInD1(
  db: D1Database,
  providerId: string,
  file: File,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  if (file.size <= 0 || file.size > MAX_MEDIA_BYTES) {
    return { ok: false, error: 'Image must be between 1 byte and 512 KB (auto-compressed on upload).' };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectImageMime(bytes);
  if (!mime) {
    return { ok: false, error: 'Upload a valid JPG, PNG, WebP, or GIF image.' };
  }
  const id = `m_${crypto.randomUUID().replace(/-/g, '')}`;
  await db
    .prepare('INSERT INTO media (id, provider_id, mime_type, data, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, providerId, mime, bytes, bytes.byteLength, new Date().toISOString())
    .run();

  return { ok: true, url: `/api/media/${id}` };
}
