import type { AppDb } from "@/db/client";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import { MAX_SITE_IMAGES } from "@/features/sites/dive-sites";
import { safeJson } from "@/lib/platform/safe-json";
import { storeDiveSiteImage } from "@/lib/platform/storage";
import {
  type DiveSiteLandmark,
  landmarkPhotoField,
  MAX_SITE_LANDMARKS,
  parseDiveSiteLandmarks,
} from "@/lib/sites/dive-site-landmarks";

/**
 * Site photos are uploaded, not pasted: a public page must never load a staff-chosen third-party host (CR-020), and uploads remove the fetch, the SSRF surface and links that change later.
 * Owns the form's field names, so create and edit cannot drift.
 */

const FIELDS = {
  mapImage: "satelliteImageFile",
  routeImage: "routeImageFile",
  gallery: "siteImageFiles",
  removeMapImage: "removeSatelliteImage",
  removeRouteImage: "removeRouteImage",
  removeGallery: "removeSiteImageUrls",
  landmarks: "landmarks",
} as const;

export type DiveSitePhotos = {
  satelliteImageUrl?: string;
  routeImageUrl?: string;
  imageUrls: string[];
  landmarks: DiveSiteLandmark[];
};

export type DiveSitePhotoResult =
  | { ok: true; photos: DiveSitePhotos }
  /** Nothing references `stored`, so the caller deletes it. */
  | { ok: false; reason: "not_configured" | "rejected"; stored: string[] };

export type ExistingDiveSitePhotos = {
  satelliteImageUrl: string | null;
  routeImageUrl: string | null;
  imageUrls: string[];
  landmarks: unknown;
};

function landmarkPhotoUrls(landmarks: unknown): string[] {
  return parseDiveSiteLandmarks(landmarks).flatMap((landmark) =>
    landmark.photoUrl ? [landmark.photoUrl] : [],
  );
}

type UploadOne = { ok: true; url?: string } | { ok: false; reason: "not_configured" | "rejected" };

/** An empty input is "nothing picked", never a failure. */
async function uploadOne(entry: FormDataEntryValue | null): Promise<UploadOne> {
  if (!(entry instanceof File) || entry.size === 0) return { ok: true, url: undefined };
  const stored = await storeDiveSiteImage({
    filename: entry.name,
    contentType: entry.type,
    bytes: await entry.arrayBuffer(),
  });
  if (stored.status === "stored") return { ok: true, url: stored.url };
  // An operator gap, not a bad file; the form says something different.
  return { ok: false, reason: stored.status === "not_configured" ? "not_configured" : "rejected" };
}

/** Fails the whole save rather than store half the picked photos. `existing` is omitted on create. A picked file replaces; a ticked "remove" clears. */
export async function uploadDiveSitePhotos(
  formData: FormData,
  existing?: ExistingDiveSitePhotos,
): Promise<DiveSitePhotoResult> {
  const newGalleryFiles = formData
    .getAll(FIELDS.gallery)
    .filter((file): file is File => file instanceof File && file.size > 0);

  const removedGallery = new Set(formData.getAll(FIELDS.removeGallery).map(String));
  const keptGallery = (existing?.imageUrls ?? []).filter((url) => !removedGallery.has(url));
  // Before any upload, so a refusal leaves no orphans.
  if (keptGallery.length + newGalleryFiles.length > MAX_SITE_IMAGES) {
    return { ok: false, reason: "rejected", stored: [] };
  }

  // File inputs are named by posted index, before `parseDiveSiteLandmarks` drops nameless rows.
  const postedLandmarks = safeJson(String(formData.get(FIELDS.landmarks) ?? "[]"));
  const rawLandmarks: unknown[] = Array.isArray(postedLandmarks) ? postedLandmarks : [];
  // Only rows the parser keeps, so a hand-made post cannot fill the bucket with orphans.
  let keptRows = 0;
  const uploadsLandmarkPhoto = rawLandmarks.map((entry) => {
    const named =
      typeof entry === "string"
        ? entry.trim() !== ""
        : typeof entry === "object" &&
          entry !== null &&
          typeof (entry as { name?: unknown }).name === "string" &&
          (entry as { name: string }).name.trim() !== "";
    if (!named || keptRows >= MAX_SITE_LANDMARKS) return false;
    keptRows += 1;
    return typeof entry === "object";
  });

  const [mapImage, routeImage, ...rest] = await Promise.all([
    uploadOne(formData.get(FIELDS.mapImage)),
    uploadOne(formData.get(FIELDS.routeImage)),
    ...newGalleryFiles.map((file) => uploadOne(file)),
    ...rawLandmarks.map((_, index) =>
      uploadOne(uploadsLandmarkPhoto[index] ? formData.get(landmarkPhotoField(index)) : null),
    ),
  ]);
  const gallery = rest.slice(0, newGalleryFiles.length);
  const landmarkUploads = rest.slice(newGalleryFiles.length);

  const results = [mapImage, routeImage, ...rest];
  const failure = results.find((result): result is Extract<UploadOne, { ok: false }> => !result.ok);
  if (failure) {
    // An unconfigured deployment explains every failure.
    const unconfigured = results.some((result) => !result.ok && result.reason === "not_configured");
    return {
      ok: false,
      reason: unconfigured ? "not_configured" : failure.reason,
      stored: results.flatMap((result) => (result.ok && result.url ? [result.url] : [])),
    };
  }

  const keepOrDrop = (
    uploaded: string | undefined,
    removeField: string,
    stored: string | null | undefined,
  ) => uploaded ?? (formData.get(removeField) === "true" ? undefined : (stored ?? undefined));

  // A kept photo must be one this site held, or a hand-made post could point at, and later queue for deletion, any stored object.
  const heldLandmarkPhotos = new Set(landmarkPhotoUrls(existing?.landmarks));
  const landmarks = parseDiveSiteLandmarks(
    rawLandmarks.map((entry, index) => {
      if (typeof entry !== "object" || entry === null) return entry;
      const uploaded = landmarkUploads[index];
      const posted = (entry as { photoUrl?: unknown }).photoUrl;
      const photoUrl =
        uploaded?.ok && uploaded.url
          ? uploaded.url
          : typeof posted === "string" && heldLandmarkPhotos.has(posted)
            ? posted
            : undefined;
      return { ...entry, photoUrl };
    }),
  );

  return {
    ok: true,
    photos: {
      landmarks,
      satelliteImageUrl: keepOrDrop(
        mapImage.ok ? mapImage.url : undefined,
        FIELDS.removeMapImage,
        existing?.satelliteImageUrl,
      ),
      routeImageUrl: keepOrDrop(
        routeImage.ok ? routeImage.url : undefined,
        FIELDS.removeRouteImage,
        existing?.routeImageUrl,
      ),
      imageUrls: [
        ...keptGallery,
        ...gallery.map((image) => (image.ok ? image.url : undefined)).filter((url) => Boolean(url)),
      ] as string[],
    },
  };
}

/** Queued for deletion only once the row is durably saved (CR-012). */
export function supersededDiveSitePhotos(
  before: ExistingDiveSitePhotos,
  after: DiveSitePhotos,
): string[] {
  const stillReferenced = new Set(
    [
      after.satelliteImageUrl,
      after.routeImageUrl,
      ...after.imageUrls,
      ...landmarkPhotoUrls(after.landmarks),
    ].filter((url): url is string => Boolean(url)),
  );
  return [
    before.satelliteImageUrl,
    before.routeImageUrl,
    ...before.imageUrls,
    ...landmarkPhotoUrls(before.landmarks),
  ]
    .filter((url): url is string => Boolean(url))
    .filter((url) => !stillReferenced.has(url));
}

/** When the row is refused, these are unreferenced and the form comes back empty, so each is queued for deletion. */
export function addedDiveSitePhotos(
  before: ExistingDiveSitePhotos | undefined,
  after: DiveSitePhotos,
): string[] {
  const held = new Set(
    before
      ? [
          before.satelliteImageUrl,
          before.routeImageUrl,
          ...before.imageUrls,
          ...landmarkPhotoUrls(before.landmarks),
        ].filter((url): url is string => Boolean(url))
      : [],
  );
  return [
    after.satelliteImageUrl,
    after.routeImageUrl,
    ...after.imageUrls,
    ...landmarkPhotoUrls(after.landmarks),
  ].filter((url): url is string => Boolean(url) && !held.has(url as string));
}

/** The deletion ledger retries what storage refuses. */
export async function abandonDiveSitePhotos(
  db: AppDb,
  shopId: string,
  urls: readonly string[],
): Promise<void> {
  for (const url of urls) {
    await queueAndAttemptMediaDeletion(db, { shopId, kind: "dive_site_photo", url });
  }
}
