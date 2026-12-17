/** No server-only imports, so a client component can pre-check without pulling in storage. */
export const ALLOWED_IMAGE_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
] as const;

/** Staff-only contact-import evidence, stored as-is and checked by magic bytes; never a photo type. */
export const PDF_CONTENT_TYPE = "application/pdf";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const MAX_IMAGE_MB = Math.round(MAX_IMAGE_BYTES / (1024 * 1024));

/** One submission's new files, so the global Server Action body limit is not an amplifier. */
export const MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION = 2;

/** Three new photos per save at the 5 MB cap stays inside the 16 MB action body. */
export const MAX_SHOPFRONT_PHOTOS = 8;
export const MAX_NEW_SHOPFRONT_PHOTOS_PER_SAVE = 3;
