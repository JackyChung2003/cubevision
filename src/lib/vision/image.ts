/** A tightly packed 8-bit RGBA image (the layout of `ImageData`). */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** Describes why an image cannot be analysed, or null when it is usable. */
export function validateImage(img: RgbaImage | null | undefined): string | null {
  if (!img) return 'No image';
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return `Invalid image size ${String(width)}×${String(height)}`;
  }
  if (!data || data.length !== width * height * 4) {
    return `Pixel buffer has ${data ? data.length : 0} bytes, expected ${width * height * 4}`;
  }
  if (width < 24 || height < 24) return `Image ${width}×${height} is too small to analyse`;
  return null;
}

/**
 * Box-filter downscale so the longest side is at most `maxSide`. Returns the input unchanged when it
 * is already small enough (no copy). The box filter averages sensor noise, which the segmentation
 * relies on.
 */
export function downscale(img: RgbaImage, maxSide: number): { image: RgbaImage; scaleX: number; scaleY: number } {
  const longest = Math.max(img.width, img.height);
  if (longest <= maxSide) return { image: img, scaleX: 1, scaleY: 1 };
  const scale = maxSide / longest;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const out = new Uint8ClampedArray(w * h * 4);
  const src = img.data;
  const sw = img.width;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * sw) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * sw + x0) * 4;
        for (let xx = x0; xx < x1; xx++, p += 4) {
          r += src[p];
          g += src[p + 1];
          b += src[p + 2];
        }
      }
      const n = (x1 - x0) * (y1 - y0);
      const q = (y * w + x) * 4;
      out[q] = r / n;
      out[q + 1] = g / n;
      out[q + 2] = b / n;
      out[q + 3] = 255;
    }
  }
  return { image: { width: w, height: h, data: out }, scaleX: w / img.width, scaleY: h / img.height };
}
