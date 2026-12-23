import { type Dispatch, type RefObject, type SetStateAction, useEffect, useRef } from "react";
import {
  listOfflineManifests,
  loadOfflineManifest,
  purgeOfflineManifestsExceptShop,
} from "@/features/boarding/offline";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import type { SavedCopyAction } from "./saved-copy";

/**
 * The cross-shop purge, on this shell too: a captain who never opens `/shop/**` on the device must not
 * keep another shop's roster decryptable. Runs on both branches and on every reconnect, and never blocks
 * a render.
 */
export function useCrossShopPurge({
  tripId,
  tenantSlugRef,
  getTenantRound,
  resolveTenant,
  dispatchSaved,
  setList,
  onListPurged,
  onTenantVerified,
  onTripPurged,
  refreshDiscarded,
  tenantChangeRevision,
}: {
  tripId: string;
  tenantSlugRef: RefObject<string | null>;
  getTenantRound: () => number | null;
  resolveTenant: () => Promise<string | null>;
  dispatchSaved: Dispatch<SavedCopyAction>;
  setList: Dispatch<SetStateAction<OfflineManifestEnvelope[] | null>>;
  onListPurged: (saved: OfflineManifestEnvelope[], currentShopSlug: string) => void;
  onTenantVerified: (currentShopSlug: string) => void;
  onTripPurged: () => void;
  refreshDiscarded: () => void;
  tenantChangeRevision: number;
}) {
  const latestTenantChangeRevision = useRef(tenantChangeRevision);
  const latestPurgeRound = useRef(0);
  latestTenantChangeRevision.current = tenantChangeRevision;
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    let cancelled = false;
    const verificationRevision = tenantChangeRevision;
    const purge = async () => {
      // Supersede this pass before resolving the new tenant; the store checks it before every deletion.
      const purgeRound = ++latestPurgeRound.current;
      const isCurrentRound = () =>
        !cancelled &&
        purgeRound === latestPurgeRound.current &&
        verificationRevision === latestTenantChangeRevision.current;
      // Re-verified each round: a reconnect is when the signed-in shop may have changed.
      tenantSlugRef.current = null;
      const slug = await resolveTenant();
      if (!isCurrentRound() || !slug) return;
      const tenantRound = getTenantRound();
      if (!tenantRound) return;
      onTenantVerified(slug);
      let purgedTripIds: string[];
      try {
        purgedTripIds = await purgeOfflineManifestsExceptShop(slug, tenantRound, {
          isCurrent: isCurrentRound,
        });
      } catch {
        // Best-effort here: the alternative is blanking the list a captain is reading. The auto-save fails its
        // round instead, where the alternative is writing two shops' rosters side by side.
        return;
      }
      if (!isCurrentRound()) return;
      // Both branches repaint: a deleted record left on `?trip=` shows another shop's divers with dead buttons.
      // The empty state names the cause. This round reports only "gone, under this tenant";
      // `savedCopyReducer` decides what was lost. Read its doc before changing this line.
      if (tripId) {
        const held = await loadOfflineManifest(tripId).catch(() => undefined);
        if (isCurrentRound() && held === null) {
          dispatchSaved({
            type: "gone",
            tenant: slug,
            ...(purgedTripIds.includes(tripId) ? { removedForOtherShop: true as const } : {}),
          });
          onTripPurged();
        }
      } else {
        await listOfflineManifests()
          .then((saved) => {
            if (isCurrentRound()) {
              setList((current) => (current === null ? current : saved));
              onListPurged(saved, slug);
            }
          })
          // Stale beats blank on a dock tablet; the next round retries.
          .catch(() => {});
      }
      // A purge round is when the retention ceiling most likely discarded unsynced roll call.
      if (isCurrentRound()) refreshDiscarded();
    };
    void purge();
    window.addEventListener("online", purge);
    return () => {
      cancelled = true;
      window.removeEventListener("online", purge);
    };
    // No `t`: a translator identity must not re-run this effect and cancel a repaint.
  }, [
    refreshDiscarded,
    resolveTenant,
    getTenantRound,
    tripId,
    tenantSlugRef,
    dispatchSaved,
    setList,
    onListPurged,
    onTenantVerified,
    onTripPurged,
    tenantChangeRevision,
  ]);
}
