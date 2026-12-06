"use client";

const MANIFEST_CHANGE_EVENT = "diveday-offline-manifest-change";
const MANIFEST_CHANGE_CHANNEL = "diveday-offline-manifest-changes-v1";
const MANIFEST_SOURCE_ID =
  globalThis.crypto?.randomUUID?.() ?? `manifest-${Math.random().toString(36).slice(2)}`;

export type OfflineManifestChangeReason =
  | "snapshot"
  | "record"
  | "sync"
  | "medical-alerts"
  | "delete"
  | "unknown";

export type OfflineManifestChangeSource = {
  origin: "same-document" | "same-context-broadcast" | "other-context-broadcast";
  reason: OfflineManifestChangeReason;
};

type ManifestBrowserWindow = {
  dispatchEvent: (event: Event) => boolean;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
};

function manifestBrowserWindow(): ManifestBrowserWindow | undefined {
  return (globalThis as typeof globalThis & { window?: ManifestBrowserWindow }).window;
}

export type OfflineManifestChangeListener = (
  tripId: string,
  source: OfflineManifestChangeSource,
) => void;

function manifestChangeReason(value: unknown): OfflineManifestChangeReason {
  if (typeof value !== "object" || value === null || !("reason" in value)) return "unknown";
  const reason = (value as { reason?: unknown }).reason;
  return reason === "snapshot" ||
    reason === "record" ||
    reason === "sync" ||
    reason === "medical-alerts" ||
    reason === "delete"
    ? reason
    : "unknown";
}

function manifestChangeOrigin(value: unknown): OfflineManifestChangeSource["origin"] {
  if (typeof value !== "object" || value === null || !("sourceId" in value)) {
    return "other-context-broadcast";
  }
  return (value as { sourceId?: unknown }).sourceId === MANIFEST_SOURCE_ID
    ? "same-context-broadcast"
    : "other-context-broadcast";
}

function validTripChange(value: unknown): value is { tripId: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "tripId" in value &&
    typeof value.tripId === "string" &&
    value.tripId.length > 0
  );
}

export function announceManifestChange(tripId: string, reason: OfflineManifestChangeReason): void {
  const change = { tripId, sourceId: MANIFEST_SOURCE_ID, reason };
  const browserWindow = manifestBrowserWindow();
  if (browserWindow) {
    browserWindow.dispatchEvent(new CustomEvent(MANIFEST_CHANGE_EVENT, { detail: change }));
  }
  // Service workers have no `window`, but they share this origin's
  // BroadcastChannel namespace with open pages. The trip key and source/reason
  // metadata are non-sensitive; receivers reload the encrypted record from storage.
  if (typeof BroadcastChannel !== "undefined") {
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(MANIFEST_CHANGE_CHANNEL);
      channel.postMessage(change);
    } catch {
      // Storage remains authoritative; the next focus/visibility reload
      // picks up the mutation when cross-context messaging is unavailable.
    } finally {
      channel?.close();
    }
  }
}

/**
 * Subscribe to committed changes in another tab or in this document. Readers
 * reload the encrypted record from storage rather than trusting the
 * cross-context trip key and source/reason metadata.
 */
export function subscribeOfflineManifestChanges(listener: OfflineManifestChangeListener) {
  const browserWindow = manifestBrowserWindow();
  if (!browserWindow) return () => {};
  const onLocalChange = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (validTripChange(detail)) {
      listener(detail.tripId, { origin: "same-document", reason: manifestChangeReason(detail) });
    }
  };
  browserWindow.addEventListener(MANIFEST_CHANGE_EVENT, onLocalChange);

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(MANIFEST_CHANGE_CHANNEL);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (validTripChange(event.data)) {
          listener(event.data.tripId, {
            origin: manifestChangeOrigin(event.data),
            reason: manifestChangeReason(event.data),
          });
        }
      };
    } catch {
      // Same-document notifications and visibility reload remain available.
    }
  }
  return () => {
    browserWindow.removeEventListener(MANIFEST_CHANGE_EVENT, onLocalChange);
    channel?.close();
  };
}
