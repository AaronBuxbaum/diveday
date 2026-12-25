import { describe, expect, it, vi } from "vitest";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import {
  anOfflineChecklistEvent,
  anOfflineManifestEnvelope,
  anOfflineRollCallEvent,
} from "@/test/offline-manifest";
import {
  type ObservedTripShop,
  observeTripShopChange,
  type SavedCopyState,
  savedCopyReducer,
} from "./saved-copy";

const EMPTY: SavedCopyState = { envelope: null, goneUnderTenant: null, removedForOtherShop: null };

function copyOf(shopSlug: string): OfflineManifestEnvelope {
  const saved = anOfflineManifestEnvelope();
  return anOfflineManifestEnvelope({
    snapshot: { shop: { ...saved.snapshot.shop, slug: shopSlug } },
  });
}

/**
 * The saved copy's two answers — "here is the record" and "the store says it
 * is gone" — arrive in either order, and the wrong reading of the second is
 * another shop's divers on screen. Every ordering is pinned here.
 */
describe("savedCopyReducer", () => {
  it("shows a loaded copy while nothing has been purged", () => {
    const copy = copyOf("blue-mantis");
    const state = savedCopyReducer(EMPTY, { type: "loaded", envelope: copy });
    expect(state.envelope).toBe(copy);
    expect(state.removedForOtherShop).toBeNull();
  });

  it("masks note text during a reread while preserving marks and times", () => {
    const copy = copyOf("blue-mantis");
    copy.events = [
      anOfflineRollCallEvent({
        checkpoint: "after_dive_1",
        status: "boarded",
        occurredAt: "2026-08-01T14:30:00.000Z",
        note: "roll-call text",
      }),
    ];
    copy.checklistEvents = [
      anOfflineChecklistEvent({
        status: "checked",
        occurredAt: "2026-08-01T14:31:00.000Z",
        note: "checklist text",
      }),
    ];

    const suppressed = savedCopyReducer(
      savedCopyReducer(EMPTY, { type: "loaded", envelope: copy }),
      { type: "suppress-notes" },
    );
    expect(savedCopyReducer(suppressed, { type: "suppress-notes" })).toBe(suppressed);

    expect(suppressed.envelope?.events[0]).toMatchObject({
      status: "boarded",
      occurredAt: "2026-08-01T14:30:00.000Z",
      note: null,
    });
    expect(suppressed.envelope?.checklistEvents[0]).toMatchObject({
      status: "checked",
      occurredAt: "2026-08-01T14:31:00.000Z",
      note: null,
    });
  });

  it("clears the copy on screen when the store says it is gone, naming whose it was", () => {
    const shown = savedCopyReducer(EMPTY, { type: "loaded", envelope: copyOf("other-shop") });
    const gone = savedCopyReducer(shown, { type: "gone", tenant: "blue-mantis" });
    expect(gone).toEqual({
      envelope: null,
      goneUnderTenant: "blue-mantis",
      removedForOtherShop: true,
    });
  });

  it("calls this shop's own aged-out copy its own, not another shop's", () => {
    const shown = savedCopyReducer(EMPTY, { type: "loaded", envelope: copyOf("blue-mantis") });
    const gone = savedCopyReducer(shown, { type: "gone", tenant: "blue-mantis" });
    expect(gone.removedForOtherShop).toBe(false);
  });

  it("never paints a read that lands after the purge, but lets it say whose copy was lost", () => {
    const gone = savedCopyReducer(EMPTY, { type: "gone", tenant: "blue-mantis" });
    expect(gone.removedForOtherShop).toBeNull();

    const late = savedCopyReducer(gone, { type: "loaded", envelope: copyOf("other-shop") });
    expect(late.envelope).toBeNull();
    expect(late.removedForOtherShop).toBe(true);
    expect(late.goneUnderTenant).toBe("blue-mantis");

    // And the latch holds for every read after it.
    const later = savedCopyReducer(late, { type: "loaded", envelope: copyOf("blue-mantis") });
    expect(later.envelope).toBeNull();
  });

  it("leaves a trip this device never saved at the plain empty state", () => {
    const gone = savedCopyReducer(EMPTY, { type: "gone", tenant: "blue-mantis" });
    const nothing = savedCopyReducer(gone, { type: "loaded", envelope: null });
    expect(nothing.envelope).toBeNull();
    expect(nothing.removedForOtherShop).toBeNull();
  });
});

describe("savedCopyReducer's other turns", () => {
  it("takes the store's word that the copy was another shop's, whatever was on screen", () => {
    const gone = { type: "gone", tenant: "blue-mantis", removedForOtherShop: true } as const;
    const shown = savedCopyReducer(EMPTY, { type: "loaded", envelope: copyOf("blue-mantis") });
    expect(savedCopyReducer(EMPTY, gone).removedForOtherShop).toBe(true);
    expect(savedCopyReducer(shown, gone).removedForOtherShop).toBe(true);
    const unsaid = { type: "gone", tenant: "blue-mantis" } as const;
    expect(savedCopyReducer(EMPTY, unsaid).removedForOtherShop).toBeNull();
    expect(savedCopyReducer(shown, unsaid).removedForOtherShop).toBe(false);
  });

  it("has no notes to mask with no copy on screen", () => {
    expect(savedCopyReducer(EMPTY, { type: "suppress-notes" })).toBe(EMPTY);
  });

  it("masks a copy where only some taps carry a note", () => {
    const copy = copyOf("blue-mantis");
    copy.events = [
      anOfflineRollCallEvent({ status: "boarded", note: null }),
      anOfflineRollCallEvent({
        clientEventId: "event-2",
        checkpoint: "after_dive_1",
        status: "not_boarded",
        note: "surfaced north",
      }),
    ];
    const shown = savedCopyReducer(EMPTY, { type: "loaded", envelope: copy });
    const masked = savedCopyReducer(shown, { type: "suppress-notes" });
    expect(masked.envelope?.events.map((event) => event.note)).toEqual([null, null]);
  });

  it("drops everything it shows when the signed-in shop no longer matches", () => {
    const shown = savedCopyReducer(EMPTY, { type: "loaded", envelope: copyOf("blue-mantis") });
    const gone = savedCopyReducer(shown, { type: "gone", tenant: "blue-mantis" });
    expect(savedCopyReducer(shown, { type: "tenant-changed" })).toEqual(EMPTY);
    expect(savedCopyReducer(gone, { type: "tenant-changed" })).toEqual(EMPTY);
  });
});

describe("observeTripShopChange", () => {
  function observe(
    observed: ObservedTripShop,
    envelope: OfflineManifestEnvelope | null,
    verifiedShop: string | null,
    tripId = "trip-1",
  ) {
    const ref = { current: observed };
    const dispatch = vi.fn();
    observeTripShopChange(ref, tripId, envelope, verifiedShop, dispatch);
    return { ref, dispatch };
  }

  it("remembers whose copy this trip showed, and says nothing", () => {
    const { ref, dispatch } = observe(null, copyOf("blue-mantis"), "blue-mantis");
    expect(ref.current).toEqual({ tripId: "trip-1", shopSlug: "blue-mantis" });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("calls a vanished copy another shop's only when the signed-in shop is proved different", () => {
    const seen = { tripId: "trip-1", shopSlug: "other-shop" };
    const { ref, dispatch } = observe(seen, null, "blue-mantis");
    expect(dispatch).toHaveBeenCalledWith({
      type: "gone",
      tenant: "blue-mantis",
      removedForOtherShop: true,
    });
    expect(ref.current).toBe(seen);
  });

  it.each([
    ["the same shop", { tripId: "trip-1", shopSlug: "blue-mantis" }, "blue-mantis", "trip-1"],
    ["no verified shop", { tripId: "trip-1", shopSlug: "other-shop" }, null, "trip-1"],
    ["another trip", { tripId: "trip-2", shopSlug: "other-shop" }, "blue-mantis", "trip-1"],
    ["nothing seen", null, "blue-mantis", "trip-1"],
  ] as const)("accuses nobody with %s", (_, seen, verified, tripId) => {
    const { dispatch } = observe(seen, null, verified, tripId);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
