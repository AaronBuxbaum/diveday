/**
 * Image upload constraints shared by server-side validation
 * (`src/lib/platform/storage/index.ts`) and client-side pre-checks (form components
 * under `src/app/**`). Split into its own file, with no server-only imports,
 * specifically so a "use client" component can import it directly rather than
 * pulling in `src/lib/platform/storage/index.ts`, which reads `process.env` for the
 * Blob token and has no business being in a client bundle (CR-011).
 */
export const ALLOWED_IMAGE_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
] as const;

/**
 * PDFs are accepted for a narrow, staff-only contact-import case: waiver,
 * medical, or receipt evidence (`storeImportWaiverDocument` /
 * `storeImportReceiptDocument`, ADR 20260724-import-verified-cards and
 * 20260816-imported-payment-history-is-evidence). They are deliberately NOT in
 * `ALLOWED_IMAGE_CONTENT_TYPES` — card, course, recap, and dive-site photos
 * stay image-only, since those are decoded, re-encoded, and rendered inline. An
 * import document is stored as-is (never rendered from its raw bytes), so it
 * skips the `sharp` pipeline and is validated by its magic bytes instead.
 */
export const PDF_CONTENT_TYPE = "application/pdf";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** `MAX_IMAGE_BYTES` in whole megabytes, for the "too big" copy callers render. */
export const MAX_IMAGE_MB = Math.round(MAX_IMAGE_BYTES / (1024 * 1024));

/**
 * A single course-editor submission proxies its files through one Server
 * Action request, whose body Next.js caps globally
 * (`next.config.ts`'s `experimental.serverActions.bodySizeLimit`). Capping how
 * many *new* gallery files one submission accepts keeps that global limit from
 * having to absorb an unbounded multi-file body — the amplifying case CR-011
 * exists to close — while still letting staff add more than one photo at a
 * time. The existing eight-photo total cap (`MAX_COURSE_IMAGES` in
 * `src/lib/training/courses.ts`) is unrelated: this bounds one upload, not the gallery.
 */
export const MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION = 2;

/**
 * The storefront's photo strip (`shops.shopfront_photo_urls`): eight in all,
 * and three new ones per save, which keeps one save's body inside the Server
 * Action limit for the same reason `MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION`
 * exists — three photos at the 5 MB cap is 15 MB of a 16 MB body.
 */
export const MAX_SHOPFRONT_PHOTOS = 8;
export const MAX_NEW_SHOPFRONT_PHOTOS_PER_SAVE = 3;
