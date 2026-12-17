import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";

/**
 * The saved copy shown on `?trip=<id>`, and what happened to it. A reducer because "the store says this
 * record is gone" (an async purge callback) and "whose record was it" (React state) arrive in either
 * order. Invariant: once `goneUnderTenant` is set, `envelope` is null and stays null, so a read in flight
 * when the record was deleted can never paint another shop's roster. Per mount: `tripId` never changes
 * under a live mount (plain `<a href>` and the worker's replay are full loads).
 */
export type SavedCopyState = {
  envelope: OfflineManifestEnvelope | null;
  /** The shop signed in when a purge answered "gone" for this trip; also the latch that keeps a late read out. */
  goneUnderTenant: string | null;
  /** `true` for another shop's copy, `false` for this shop's own aging out, `null` for nothing lost. */
  removedForOtherShop: boolean | null;
};

export type SavedCopyAction =
  | { type: "loaded"; envelope: OfflineManifestEnvelope | null }
  | { type: "suppress-notes" }
  | { type: "gone"; tenant: string; removedForOtherShop?: true }
  | { type: "tenant-changed" };

export type ObservedTripShop = { tripId: string; shopSlug: string } | null;

export function observeTripShopChange(
  observedRef: { current: ObservedTripShop },
  tripId: string,
  envelope: OfflineManifestEnvelope | null,
  verifiedShop: string | null,
  dispatch: (action: SavedCopyAction) => void,
) {
  if (envelope) {
    observedRef.current = { tripId, shopSlug: envelope.snapshot.shop.slug };
    return;
  }
  const observed = observedRef.current;
  if (observed?.tripId === tripId && verifiedShop && observed.shopSlug !== verifiedShop) {
    // The prior copy and the verified tenant prove it foreign; a missing record alone does not.
    dispatch({ type: "gone", tenant: verifiedShop, removedForOtherShop: true });
  }
}

export function savedCopyReducer(state: SavedCopyState, action: SavedCopyAction): SavedCopyState {
  switch (action.type) {
    case "suppress-notes":
      if (!state.envelope) return state;
      if (
        [...state.envelope.events, ...state.envelope.checklistEvents].every(
          (event) => event.note === null || event.note === undefined,
        )
      ) {
        return state;
      }
      return {
        ...state,
        envelope: {
          ...state.envelope,
          events: state.envelope.events.map((event) => ({ ...event, note: null })),
          checklistEvents: state.envelope.checklistEvents.map((event) => ({
            ...event,
            note: null,
          })),
        },
      };
    case "tenant-changed":
      // A sync found the signed-in shop no longer matches: keep the store, clear identity and controls until a
      // fresh tenant lookup succeeds.
      return { envelope: null, goneUnderTenant: null, removedForOtherShop: null };
    case "loaded":
      if (state.goneUnderTenant === null) return { ...state, envelope: action.envelope };
      // A read issued before the store answered "gone": it names the loss and is never shown.
      return {
        ...state,
        envelope: null,
        removedForOtherShop:
          action.envelope === null
            ? state.removedForOtherShop
            : action.envelope.snapshot.shop.slug !== state.goneUnderTenant,
      };
    case "gone":
      return {
        envelope: null,
        goneUnderTenant: action.tenant,
        removedForOtherShop:
          // mutation-ok: the action carries `true` or nothing, so `||` reads the same
          action.removedForOtherShop ??
          (state.envelope === null
            ? state.removedForOtherShop
            : state.envelope.snapshot.shop.slug !== action.tenant),
      };
  }
}
