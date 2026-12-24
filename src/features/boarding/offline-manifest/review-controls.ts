import { type Dispatch, type RefObject, useEffect, useMemo, useState } from "react";
import type { CopyCaveat } from "@/features/boarding/manifest-deck";
import {
  type OfflineManifestEnvelope,
  offlineFallbackReason,
} from "@/lib/boarding/offline-manifests";
import type { SavedCopyAction } from "./saved-copy";
import { useDeviceOnline } from "./use-device-online";
import type { SelectedTripStorageState } from "./use-selected-trip-storage";

export function useFreshnessTick() {
  const [, forceFreshnessRecompute] = useState(0);
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    // effect-ok: over the limit when the rule was set
    const interval = setInterval(() => forceFreshnessRecompute((tick) => tick + 1), 60_000);
    return () => clearInterval(interval);
  }, []);
}

/** A worker fallback remains distinct from a copy deliberately opened online. */
export function useCopyCaveat(searchParams: Pick<URLSearchParams, "get">) {
  const deviceOnline = useDeviceOnline();
  const fallback = useMemo(() => offlineFallbackReason(searchParams), [searchParams]);
  const servedWithoutAnswer = fallback !== null && deviceOnline;
  const copyCaveat: CopyCaveat = !deviceOnline
    ? "offline"
    : servedWithoutAnswer
      ? "unanswered"
      : "online";
  return { fallback, servedWithoutAnswer, copyCaveat };
}

/** A late review response may update the screen only in its verified tenant and trip. */
export function offlineReviewControls({
  resolveTenant,
  getTenantRound,
  verifiedTenantSlugRef,
  selectedTripStorageRef,
  tripId,
  dispatchSaved,
}: {
  resolveTenant: () => Promise<string | null>;
  getTenantRound: () => number | null;
  verifiedTenantSlugRef: RefObject<string | null>;
  selectedTripStorageRef: RefObject<SelectedTripStorageState>;
  tripId: string | null;
  dispatchSaved: Dispatch<SavedCopyAction>;
}) {
  return {
    /** Rejects unless the shop on screen is the one signed in. */
    async reviewTenant() {
      const shopSlug = await resolveTenant();
      const round = getTenantRound();
      if (!shopSlug || round === null || shopSlug !== verifiedTenantSlugRef.current)
        throw new Error("no verified tenant");
      return { shopSlug, round };
    },
    onReviewEnvelope(next: OfflineManifestEnvelope) {
      if (
        next.snapshot.shop.slug !== verifiedTenantSlugRef.current ||
        next.snapshot.manifests[0].trip.id !== tripId
      )
        return;
      selectedTripStorageRef.current.changeRevision += 1;
      dispatchSaved({ type: "loaded", envelope: next });
    },
  };
}
