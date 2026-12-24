import { fieldOf, isRecord } from "@/lib/platform/unknown-value";
import { isOfflineManifestPayload, offlineManifestSnapshotIssued } from "./offline-manifest-shapes";
import type { OfflineManifestPayload } from "./offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "./roll-call-protocol";

/** `GET /api/offline-manifests/upcoming`'s answer; both readers name its keys, so a changed route fails `tsc`. */
export type OfflineManifestUpcomingResponse = {
  shop: OfflineManifestPayload["shop"];
  payloads: OfflineManifestPayload[];
  /** Who asked: a device holding another person's alert words wipes them first. */
  viewer: { personId: string };
  /**
   * Per departure, whether this viewer may still hold its alert words, read live: a refresh drops
   * them for anyone taken off the boat (H-20261023-medical-alert-for-the).
   */
  mayHoldMedicalAlertWords: Record<string, boolean>;
};

/** Which shop this browser is signed in as, and nothing else: a type of its own so it never grows names. */
export type OfflineManifestIdentityResponse = {
  shop: { slug: string };
};

/** The 401, with the worker's words in the reader's language: the worker cannot reach the bundles. */
export type OfflineManifestSignedOutResponse = {
  error: "authentication_required";
  signIn: { title: string; body: string };
};

export const OFFLINE_MANIFEST_SIGN_IN_PATH = `/sign-in?callbackUrl=${encodeURIComponent("/offline-manifest")}`;

export function isOfflineManifestReturn(value: string | null | undefined): boolean {
  return value === "/offline-manifest";
}

/** A shop, `signedOut`, or null when no answer could be had. */
export type OfflineManifestIdentity =
  | { shopSlug: string }
  | { signedOut: true; words: { title: string; body: string } | null }
  | null;

/**
 * The tenant slug from an unvalidated body, or null: `{}` has none, and
 * `purgeOfflineManifestsExceptShop("")` would purge every saved roster; "could not tell" is never a slug.
 */
export function offlineManifestShopSlug(body: unknown): string | null {
  // Off the route's declared type, so a renamed key fails `tsc` here.
  const shop = fieldOf(body, "shop" satisfies keyof OfflineManifestIdentityResponse);
  const slug = fieldOf(shop, "slug" satisfies keyof OfflineManifestIdentityResponse["shop"]);
  return typeof slug === "string" && slug.length > 0 ? slug : null;
}

/** Who asked, from an unvalidated body; null runs no wipe-for-another-person round. */
export function offlineManifestViewerPersonId(body: unknown): string | null {
  const viewer = fieldOf(body, "viewer" satisfies keyof OfflineManifestUpcomingResponse);
  const personId = fieldOf(
    viewer,
    "personId" satisfies keyof OfflineManifestUpcomingResponse["viewer"],
  );
  return typeof personId === "string" && personId.length > 0 ? personId : null;
}

/** Anything but an explicit `true` drops the words. */
export function offlineManifestMayHoldMedicalAlertWords(
  body: unknown,
  tripId: string | undefined,
): boolean {
  if (!tripId) return false;
  const mayHoldMedicalAlertWords = fieldOf(
    body,
    "mayHoldMedicalAlertWords" satisfies keyof OfflineManifestUpcomingResponse,
  );
  if (!isRecord(mayHoldMedicalAlertWords)) return false;
  return (
    Object.hasOwn(mayHoldMedicalAlertWords, tripId) && mayHoldMedicalAlertWords[tripId] === true
  );
}

/** The board from an unvalidated body, or an empty array; a payload with no shop or trip is left out. */
export function offlineManifestPayloads(body: unknown): OfflineManifestPayload[] {
  const payloads = fieldOf(body, "payloads" satisfies keyof OfflineManifestUpcomingResponse);
  return Array.isArray(payloads) ? payloads.filter(isOfflineManifestPayload) : [];
}

/** `navigator.onLine` is not an answer: a hung lookup would stall the purge and the reconcile. */
const TENANT_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * Server-verified tenant, never a slug read off a held snapshot
 * (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "fetchOfflineManifestIdentity").
 */
export async function fetchOfflineManifestIdentity(): Promise<OfflineManifestIdentity> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TENANT_LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch("/api/offline-manifests/identity", {
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (response.status === 401) {
      const body: unknown = await response.json().catch(() => null);
      const words = fieldOf(body, "signIn" satisfies keyof OfflineManifestSignedOutResponse);
      const title = fieldOf(
        words,
        "title" satisfies keyof OfflineManifestSignedOutResponse["signIn"],
      );
      const text = fieldOf(
        words,
        "body" satisfies keyof OfflineManifestSignedOutResponse["signIn"],
      );
      return {
        signedOut: true,
        words: typeof title === "string" && typeof text === "string" ? { title, body: text } : null,
      };
    }
    if (!response.ok) return null;
    const shopSlug = offlineManifestShopSlug(await response.json());
    return shopSlug ? { shopSlug } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchOfflineManifestShopSlug(): Promise<string | null> {
  const identity = await fetchOfflineManifestIdentity();
  return identity && "shopSlug" in identity ? identity.shopSlug : null;
}

/** What the page read its rows at: the erasure epoch and the snapshot revision (0 before any copy). */
export type OfflineManifestSnapshotRequest = {
  erasureEpoch: number;
  snapshotRevision: number;
  coherentSchedule?: true;
};

export type OfflineManifestSnapshotResponse = { snapshotId: string; erasureEpochToken: string };

/** Its 409: the page's rows are older than the server now holds. */
export const OFFLINE_MANIFEST_STALE_READ = "stale_read";

/**
 * Makes the page's payload a savable copy, issued under the erasure fence. `"stale_read"`: an erasure
 * or newer copy landed after the read, so the caller re-reads; null: nothing is saved.
 */
export async function claimOfflineManifestSnapshot(
  payload: OfflineManifestPayload,
  options?: { onStale?: () => void },
): Promise<OfflineManifestPayload | typeof OFFLINE_MANIFEST_STALE_READ | null> {
  const { readAt, ...rest } = payload;
  if (readAt === undefined) return payload;
  const trip = payload.manifests[0]?.trip;
  const tripId = trip?.id;
  if (!tripId) return null;
  if (readAt.coherentSchedule !== true) return null;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TENANT_LOOKUP_TIMEOUT_MS);
  try {
    const body = {
      erasureEpoch: readAt.erasureEpoch,
      snapshotRevision: readAt.snapshotRevision,
      schedule: {
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        meetingWindows: payload.rollCallMeetingDays ?? [],
      },
    };
    const response = await fetch(`/api/offline-manifests/${encodeURIComponent(tripId)}/snapshot`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...ROLL_CALL_PROTOCOL_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (response.status === 409) {
      options?.onStale?.();
      return OFFLINE_MANIFEST_STALE_READ;
    }
    if (!response.ok) return null;
    const issued = offlineManifestSnapshotIssued(await response.json());
    return issued ? { ...rest, ...issued } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
