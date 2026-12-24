/**
 * The named things a crew points at underwater, as the shop wrote them down.
 *
 * These used to be half shop-owned and half DiveDay's: the *names* came off the
 * site row (`dive_sites.landmarks`, a list of strings), and the paragraph under
 * each one came from a lookup table in this file keyed by site name and
 * landmark name. So "Molasses Reef" + "Molasses Reef Light" had a sentence
 * about staying oriented around the central reef, and every landmark any real
 * shop typed fell through to one generic line — a shop could name its landmarks
 * and could never say anything about them. Worse, the seven that did have copy
 * were unreachable: rename the site and the paragraph silently vanished.
 *
 * A landmark is now a record with its own words on it. `kind` stays a code —
 * it is a category with a translated label, the same shape a readiness status
 * has — and `note` is the shop's own prose, in the shop's own language,
 * rendered as typed.
 */

import type { z } from "zod";
import { isManagedStorageUrl } from "@/lib/platform/blob-host";
import { isOneOf } from "@/lib/platform/is-one-of";
import { safeJson } from "@/lib/platform/safe-json";
import { isRecord } from "@/lib/platform/unknown-value";
import type { diveSiteLandmark } from "./dive-site-landmark-shape";

/**
 * The categorical "type" of a named landmark — a code, not a rendered word.
 * `pointOfInterest` is the fallback for a landmark whose kind was never chosen.
 */
export type DiveSiteLandmarkKind =
  | "navigationMark"
  | "reefHistory"
  | "wreckFeature"
  | "underwaterMonument"
  | "reefFormation"
  | "pointOfInterest";

export const DIVE_SITE_LANDMARK_KINDS: readonly DiveSiteLandmarkKind[] = [
  "pointOfInterest",
  "navigationMark",
  "reefFormation",
  "reefHistory",
  "wreckFeature",
  "underwaterMonument",
];

/** An empty `note` means the briefing says nothing extra; `photoUrl` is absent, not empty, when there is none. */
export type DiveSiteLandmark = z.infer<typeof diveSiteLandmark>;

/**
 * A photo URL a public page may render: one our own storage produced, or a
 * root-relative path (a bundled demo photo, or what a local deployment
 * stores). The same rule the site CSV import holds image columns to
 * (`managedImageUrl` in `dive-site-import.ts`), and for the same reason — a
 * public briefing must never fetch from a host a staffer typed. `//host/x` is
 * protocol-relative, not root-relative, and is exactly the shape refused.
 */
function landmarkPhotoUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048) return undefined;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  return isManagedStorageUrl(value) ? value : undefined;
}

/**
 * The file input for the landmark at `index` of the posted `landmarks` list.
 * `LandmarkEditor` renames each input as rows come and go, so the index always
 * names a row of the JSON it posts beside them.
 */
export function landmarkPhotoField(index: number): string {
  return `landmarkPhotoFile-${index}`;
}

/** The most landmarks one site may carry — a briefing, not a gazetteer. */
export const MAX_SITE_LANDMARKS = 8;

const MAX_LANDMARK_NAME = 80;
const MAX_LANDMARK_NOTE = 400;

function isKind(value: unknown): value is DiveSiteLandmarkKind {
  return isOneOf(DIVE_SITE_LANDMARK_KINDS, value);
}

/**
 * Landmarks from anywhere untrusted — a form post, an imported template —
 * reduced to the shape every renderer can assume.
 *
 * Never throws: anything unusable is dropped, and an empty list is the ordinary
 * answer for most sites.
 */
export function parseDiveSiteLandmarks(raw: unknown): DiveSiteLandmark[] {
  const list = typeof raw === "string" ? safeJson(raw) : raw;
  if (!Array.isArray(list)) return [];
  const landmarks: DiveSiteLandmark[] = [];
  for (const entry of list) {
    if (landmarks.length >= MAX_SITE_LANDMARKS) break;
    if (!isRecord(entry)) continue;
    const { name, kind, note, photoUrl } = entry;
    if (typeof name !== "string") continue;
    const trimmed = name.trim().slice(0, MAX_LANDMARK_NAME);
    if (!trimmed) continue;
    const photo = landmarkPhotoUrl(photoUrl);
    landmarks.push({
      name: trimmed,
      kind: isKind(kind) ? kind : "pointOfInterest",
      note: typeof note === "string" ? note.trim().slice(0, MAX_LANDMARK_NOTE) : "",
      ...(photo ? { photoUrl: photo } : {}),
    });
  }
  return landmarks;
}
