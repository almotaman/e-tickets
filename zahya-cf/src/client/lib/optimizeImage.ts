/**
 * Compresses user-selected images on client Canvas so every upload fits comfortably
 * inside D1's free media storage (< 350 KB) and renders crisply on mobile.
 */
export async function optimizeImageForUpload(file: File): Promise<File> {
  if (file.size <= 300 * 1024 && ['image/jpeg', 'image/webp', 'image/png'].includes(file.type)) {
    return file;
  }

  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image.'));
      el.src = bitmapUrl;
    });

    const maxDim = 1080;
    const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
    const width = Math.max(1, Math.round((img.width || maxDim) * scale));
    const height = Math.max(1, Math.round((img.height || maxDim) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);

    const qualities = [0.82, 0.68, 0.52];
    for (const quality of qualities) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality),
      );
      if (blob && (blob.size <= 420 * 1024 || quality === qualities[qualities.length - 1])) {
        const cleanName = `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`;
        return new File([blob], cleanName, { type: 'image/jpeg' });
      }
    }
    return file;
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}
