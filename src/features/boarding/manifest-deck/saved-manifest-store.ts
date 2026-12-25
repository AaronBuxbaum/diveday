import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";

export type OnManifestReload = (
  envelope: OfflineManifestEnvelope | null,
  externalSync: boolean,
) => void;

/** One trip's copy on this phone, read again on focus, on return to view, and when another tab writes it. */
export function savedManifestStore(
  tripId: string,
  standsAlone: boolean,
  onReload: { readonly current: OnManifestReload },
) {
  const revision = { current: Symbol() };
  let saved: OfflineManifestEnvelope | null = null;
  let changed = () => {};
  let reread = () => {};

  const write = (envelope: OfflineManifestEnvelope | null, expectedRevision?: symbol) => {
    if (envelope && envelope.snapshot.manifests[0].trip.id !== tripId) return false;
    if (expectedRevision !== undefined && expectedRevision !== revision.current) {
      reread();
      return false;
    }
    revision.current = Symbol();
    saved = envelope;
    changed();
    return true;
  };

  const subscribe = (onChange: () => void) => {
    if (!tripId) return () => {};
    let active = true;
    let request = Symbol();
    let externalSync = false;
    const reload = () => {
      const currentRequest = Symbol();
      request = currentRequest;
      const readAt = revision.current;
      void loadOfflineManifest(tripId)
        .then((envelope) => {
          if (!active || currentRequest !== request) return;
          if (readAt !== revision.current) {
            reload();
            return;
          }
          if (write(envelope)) {
            const observedSync = externalSync;
            externalSync = false;
            onReload.current(envelope, observedSync);
          }
        })
        .catch(() => {});
    };
    changed = onChange;
    reread = reload;
    if (standsAlone) reload();
    const invalidateAndReload = () => {
      revision.current = Symbol();
      reload();
    };
    const unsubscribe = subscribeOfflineManifestChanges((changedTripId, source) => {
      if (
        changedTripId === tripId &&
        (standsAlone || source.origin === "other-context-broadcast")
      ) {
        if (source.reason === "sync") externalSync = true;
        invalidateAndReload();
      }
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") invalidateAndReload();
    };
    window.addEventListener("focus", invalidateAndReload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      changed = () => {};
      reread = () => {};
      unsubscribe();
      window.removeEventListener("focus", invalidateAndReload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  };

  return { tripId, standsAlone, revision, read: () => saved, write, subscribe };
}
