import type { Metadata, Sharp as SharpImage } from "sharp";

/** Rejects a decompression bomb from header dimensions, before the full decode. */
const MAX_IMAGE_PIXELS = 40_000_000;

const OUTPUT_JPEG_QUALITY = 85;

/** Long-edge cap for stored display images; only ever shrinks. */
const MAX_OUTPUT_DIMENSION = 2048;

/**
 * What the bytes decoded as, independent of the caller's claimed content-type on purpose: a file
 * must pass both. Sharp's "heif" covers HEIC.
 */
const DECODABLE_FORMATS = new Set(["jpeg", "png", "webp", "heif"]);

export type ProcessedImage = { ok: true; bytes: Buffer; contentType: "image/jpeg" } | { ok: false };

/**
 * Decodes the real bytes, rejects other formats and decompression bombs, then re-encodes to JPEG,
 * which strips EXIF/GPS metadata; `.rotate()` applies the orientation tag first.
 */
export async function processImage(bytes: ArrayBuffer | Buffer): Promise<ProcessedImage> {
  const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let image: SharpImage;
  let metadata: Metadata;
  // Loaded on first upload: a static import puts libvips in every page's trace. Outside the `try`,
  // because a missing native is a broken deployment, not a bad image.
  const { default: sharp } = await import("sharp");
  try {
    // The constructor can throw synchronously; fail closed the same way.
    image = sharp(input);
    metadata = await image.metadata();
  } catch {
    return { ok: false };
  }
  if (!metadata.format || !DECODABLE_FORMATS.has(metadata.format)) return { ok: false };
  if (!metadata.width || !metadata.height) return { ok: false };
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) return { ok: false };

  try {
    const reencoded = await image
      .rotate()
      .resize(MAX_OUTPUT_DIMENSION, MAX_OUTPUT_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: OUTPUT_JPEG_QUALITY })
      .toBuffer();
    return { ok: true, bytes: reencoded, contentType: "image/jpeg" };
  } catch {
    return { ok: false };
  }
}
