import { ALLOWED_IMAGE_CONTENT_TYPES, MAX_IMAGE_BYTES, PDF_CONTENT_TYPE } from "../image-limits";

export { MAX_IMAGE_BYTES, MAX_IMAGE_MB } from "../image-limits";
export { allocatePrivatePersonPhoto, uploadPrivatePersonPhoto } from "./private-person-photo";

import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { processImage } from "./process-image";
import { deleteS3Image, s3ImageStorageProvider, s3StorageConfigSchema } from "./s3";
import { purgeS3Versions } from "./s3-versions";

/**
 * The image-storage seam: one entry point so uploads stay testable without credentials. Callers
 * share validation but keep separate key prefixes so namespaces never mix.
 */
export type StoredImage =
  | { status: "stored"; url: string }
  | { status: "not_configured" }
  | { status: "failed" };

/**
 * Every key prefix this module may write. `infra/lib/infra-stack.ts` derives its CloudFront
 * behaviours and the uploader's IAM grant from it (`media-distribution.test.ts`), so a new prefix
 * forces the public-or-private decision.
 */
export const MEDIA_KEY_PREFIXES = [
  "arrival",
  "courses",
  "dive-sites",
  "import-receipts",
  "import-waivers",
  "medical-clearances",
  "private-person-photos",
  "recap",
  "shop-heroes",
  "shop-logos",
  "staff-profiles",
] as const;

type MediaKeyPrefix = (typeof MEDIA_KEY_PREFIXES)[number];

export type ImageUpload = {
  /** A random suffix keeps names unique. */
  keyPrefix: MediaKeyPrefix;
  filename: string;
  contentType: string;
  /** A `File`'s raw bytes on the way in; `processImage`'s re-encoded output on the way out. */
  bytes: ArrayBuffer | Buffer;
};

export interface ImageStorageProvider {
  upload(input: ImageUpload): Promise<StoredImage>;
}

export const MAX_COURSE_IMAGE_BYTES = MAX_IMAGE_BYTES;
const MAX_RECAP_IMAGE_BYTES = MAX_IMAGE_BYTES;
const MAX_DIVE_SITE_IMAGE_BYTES = MAX_IMAGE_BYTES;
const MAX_SHOP_LOGO_BYTES = MAX_IMAGE_BYTES;
export const MAX_SHOP_HERO_BYTES = MAX_IMAGE_BYTES;
const MAX_ARRIVAL_IMAGE_BYTES = MAX_IMAGE_BYTES;
const ALLOWED_CONTENT_TYPES = new Set<string>(ALLOWED_IMAGE_CONTENT_TYPES);

type Fetch = typeof fetch;

/** Lives in its own file so a client component can import it without pulling in `sharp`. */
export {
  isManagedStorageUrl,
  managedImageRemotePatterns,
} from "../blob-host";
export {
  deleteS3Image,
  readS3Object,
} from "./s3";

/** Every accepted upload is re-encoded to JPEG (`processImage`); keep the stored name honest. */
function withJpegExtension(filename: string): string {
  return `${filename.replace(/\.[a-z0-9]+$/i, "")}.jpg`;
}

/** A PDF import document is stored as-is; keep the stored name's extension honest. */
function withPdfExtension(filename: string): string {
  return `${filename.replace(/\.[a-z0-9]+$/i, "")}.pdf`;
}

/** `%PDF-`: routing reads the bytes, never the caller's content-type claim. */
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

function looksLikePdf(bytes: ArrayBuffer | Buffer): boolean {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return view.length >= PDF_MAGIC.length && PDF_MAGIC.every((byte, i) => view[i] === byte);
}

const disabledImageStorageProvider: ImageStorageProvider = {
  async upload() {
    return { status: "not_configured" };
  },
};

/** The one reading of the media storage environment, so no caller invents its own variable names. */
export function mediaStorageConfigFromEnvironment(env: Environment = liveEnvironment()) {
  return s3StorageConfigSchema.safeParse({
    bucket: env.MEDIA_BUCKET_NAME,
    region: env.MEDIA_AWS_REGION,
    accessKeyId: env.MEDIA_AWS_ACCESS_KEY_ID,
    secretAccessKey: env.MEDIA_AWS_SECRET_ACCESS_KEY,
    publicUrlBase: env.MEDIA_PUBLIC_URL_BASE,
  });
}

export function imageStorageProviderFromEnvironment(
  env: Environment = liveEnvironment(),
  fetchImpl: Fetch = fetch,
): ImageStorageProvider {
  const config = mediaStorageConfigFromEnvironment(env);
  return config.success
    ? s3ImageStorageProvider(config.data, fetchImpl)
    : disabledImageStorageProvider;
}

export type DeleteImageResult = { ok: true } | { ok: false; error: string };

/**
 * Deletes a stored object by URL and reports whether it worked, the primitive
 * `src/db/platform/media-deletions.ts` retries; unconfigured storage counts as success.
 */
export async function deleteStoredImageTracked(
  url: string,
  env: Environment = liveEnvironment(),
  fetchImpl: Fetch = fetch,
): Promise<DeleteImageResult> {
  const config = mediaStorageConfigFromEnvironment(env);
  if (!config.success) return { ok: true };
  return deleteS3Image(url, config.data, fetchImpl);
}

/** Best-effort delete of an object written but rejected before anything referenced it. */
export async function deleteStoredImage(
  url: string,
  env: Environment = liveEnvironment(),
  fetchImpl: Fetch = fetch,
): Promise<void> {
  await deleteStoredImageTracked(url, env, fetchImpl);
}

/** The caller decides what an unconfigured provider means. */
export async function storeCourseImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "courses" }, MAX_COURSE_IMAGE_BYTES, provider);
}

export async function storeRecapImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "recap" }, MAX_RECAP_IMAGE_BYTES, provider);
}

/**
 * A staff-pasted third-party URL is fetched once and re-stored here, so public dive-site pages
 * never request a host outside this app.
 */
export async function storeDiveSiteImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "dive-sites" }, MAX_DIVE_SITE_IMAGE_BYTES, provider);
}

export async function storeShopLogoImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "shop-logos" }, MAX_SHOP_LOGO_BYTES, provider);
}

/**
 * The storefront hero, shown on `/s/[shopSlug]`: `shop-heroes` must stay one of
 * `PUBLIC_MEDIA_PREFIXES` in `infra/lib/infra-stack.ts`, or the upload succeeds and nobody sees it.
 */
export async function storeStaffProfileImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "staff-profiles" }, MAX_SHOP_HERO_BYTES, provider);
}

export async function storeShopHeroImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "shop-heroes" }, MAX_SHOP_HERO_BYTES, provider);
}

/**
 * A shop's arrival landmark photo. Served at the edge because `next/image` fetches without
 * credentials, so it is protected by its key's entropy like `recap/`; it is still shown only to a
 * booking holder, never on the anonymous trip page.
 */
export async function storeArrivalImage(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  return storeImage({ ...upload, keyPrefix: "arrival" }, MAX_ARRIVAL_IMAGE_BYTES, provider);
}

/**
 * An imported waiver or medical scan (ADR 20260724-import-waiver-acceptance). An image is
 * re-encoded; a real PDF, by its magic bytes, is stored as-is; anything else is refused.
 */
export async function storeImportWaiverDocument(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  const scoped: ImageUpload = { ...upload, keyPrefix: "import-waivers" };
  if (looksLikePdf(upload.bytes)) {
    return storePdfDocument(scoped, MAX_IMAGE_BYTES, provider);
  }
  return storeImage(scoped, MAX_IMAGE_BYTES, provider);
}

/**
 * A physician's evaluation for a medical referral, in its own namespace; bytes handled like
 * imported waiver evidence, and destroyed by `anonymizeDiver`.
 */
export async function storeMedicalClearanceDocument(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  const scoped: ImageUpload = { ...upload, keyPrefix: "medical-clearances" };
  if (looksLikePdf(upload.bytes)) {
    return storePdfDocument(scoped, MAX_IMAGE_BYTES, provider);
  }
  return storeImage(scoped, MAX_IMAGE_BYTES, provider);
}

/** A contact import's receipt, kept out of waiver and public-media namespaces. */
export async function storeImportReceiptDocument(
  upload: Omit<ImageUpload, "keyPrefix">,
  provider: ImageStorageProvider = imageStorageProviderFromEnvironment(),
): Promise<StoredImage> {
  const scoped: ImageUpload = { ...upload, keyPrefix: "import-receipts" };
  if (looksLikePdf(upload.bytes)) {
    return storePdfDocument(scoped, MAX_IMAGE_BYTES, provider);
  }
  return storeImage(scoped, MAX_IMAGE_BYTES, provider);
}

/** Stores a PDF without the image pipeline, after re-checking size and the `%PDF-` signature. */
async function storePdfDocument(
  upload: ImageUpload,
  maxBytes: number,
  provider: ImageStorageProvider,
): Promise<StoredImage> {
  if (upload.bytes.byteLength === 0 || upload.bytes.byteLength > maxBytes) {
    return { status: "failed" };
  }
  if (!looksLikePdf(upload.bytes)) return { status: "failed" };
  return provider.upload({
    ...upload,
    filename: withPdfExtension(upload.filename),
    contentType: PDF_CONTENT_TYPE,
  });
}

async function storeImage(
  upload: ImageUpload,
  maxBytes: number,
  provider: ImageStorageProvider,
): Promise<StoredImage> {
  if (!ALLOWED_CONTENT_TYPES.has(upload.contentType)) return { status: "failed" };
  if (upload.bytes.byteLength === 0 || upload.bytes.byteLength > maxBytes) {
    return { status: "failed" };
  }
  const processed = await processImage(upload.bytes);
  if (!processed.ok) return { status: "failed" };
  return provider.upload({
    ...upload,
    filename: withJpegExtension(upload.filename),
    contentType: processed.contentType,
    bytes: processed.bytes,
  });
}

export async function purgeStoredImageTracked(url: string): Promise<DeleteImageResult> {
  const config = mediaStorageConfigFromEnvironment();
  if (!config.success) return { ok: false, error: "media_storage_unconfigured" };
  return purgeS3Versions(url, config.data);
}
