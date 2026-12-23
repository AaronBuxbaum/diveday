// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import { savedCopy } from "./section-fixtures.test-support";
import { useSelectedTripEnvelopeHandler } from "./selected-trip-envelope";

const t = offlineManifestTranslator("en-US");

describe("selected trip envelope status", () => {
  it("sets status when a copy appears after an empty read, then preserves a local save confirmation", () => {
    const envelope = savedCopy();
    const tripId = envelope.snapshot.manifests[0]?.trip.id;
    if (!tripId) throw new Error("fixture missing trip id");
    const { result, rerender } = renderHook(
      ({ selectedTripId }: { selectedTripId: string }) => {
        const [message, setMessage] = useState("");
        const handler = useSelectedTripEnvelopeHandler({
          tripId: selectedTripId,
          verifiedTenantSlugRef: useRef<string | null>("blue-mantis"),
          dispatchSaved: vi.fn(),
          setCheckpoint: vi.fn(),
          tripNoticeForEnvelope: vi.fn(() => ""),
          tripPurgedRef: useRef(false),
          setMessage,
          t,
        });
        return { handler, message, setMessage };
      },
      { initialProps: { selectedTripId: tripId } },
    );

    act(() => result.current.handler(null));
    expect(result.current.message).toBe(t("shared.offlineManifest.reconcile.noneForTrip"));

    act(() => result.current.handler(envelope));
    expect(result.current.message).toBe(t("shared.offlineManifest.reconcile.ready"));

    act(() => result.current.setMessage(t("shared.offlineManifest.single.record.saved")));
    act(() => result.current.handler({ ...envelope, checklistEvents: [] }));
    expect(result.current.message).toBe(t("shared.offlineManifest.single.record.saved"));

    rerender({ selectedTripId: "another-trip" });
    act(() => result.current.handler(null));
    expect(result.current.message).toBe(t("shared.offlineManifest.reconcile.noneForTrip"));
  });
});

describe("selected trip envelope handler", () => {
  function handlerWith({
    purged = false,
    checkpoint = "after_dive_1",
  }: {
    purged?: boolean;
    checkpoint?: RollCallCheckpoint;
  } = {}) {
    const dispatchSaved = vi.fn();
    const hook = renderHook(() => {
      const [current, setCheckpoint] = useState<RollCallCheckpoint>(checkpoint);
      const [message, setMessage] = useState("");
      const handler = useSelectedTripEnvelopeHandler({
        tripId: "trip-1",
        verifiedTenantSlugRef: useRef<string | null>("blue-mantis"),
        dispatchSaved,
        setCheckpoint,
        tripNoticeForEnvelope: () => "",
        tripPurgedRef: useRef(purged),
        setMessage,
        t,
      });
      return { handler, current, message };
    });
    return { ...hook, dispatchSaved };
  }

  function withDives(plannedDives: number) {
    const envelope = savedCopy();
    const trip = envelope.snapshot.manifests[0]?.trip;
    if (!trip) throw new Error("fixture missing trip");
    trip.plannedDives = plannedDives;
    return envelope;
  }

  it("shows the copy it read", () => {
    const envelope = savedCopy();
    const { result, dispatchSaved } = handlerWith();
    act(() => result.current.handler(envelope));
    expect(dispatchSaved).toHaveBeenCalledWith({ type: "loaded", envelope });
  });

  it("calls a copy that vanished under another signed-in shop that shop's loss", () => {
    const envelope = savedCopy();
    envelope.snapshot.shop.slug = "other-shop";
    const { result, dispatchSaved } = handlerWith();
    act(() => result.current.handler(envelope));
    act(() => result.current.handler(null));
    expect(dispatchSaved).toHaveBeenCalledWith({
      type: "gone",
      tenant: "blue-mantis",
      removedForOtherShop: true,
    });
  });

  it("keeps a checkpoint the copy's trip has, and goes back to the dock for one it lacks", () => {
    const { result } = handlerWith({ checkpoint: "after_dive_2" });
    act(() => result.current.handler(withDives(2)));
    expect(result.current.current).toBe("after_dive_2");
    act(() => result.current.handler(withDives(1)));
    expect(result.current.current).toBe("departure");
  });

  it("leaves the checkpoint alone when there is no copy to read it from", () => {
    const { result } = handlerWith({ checkpoint: "after_dive_2" });
    act(() => result.current.handler(null));
    expect(result.current.current).toBe("after_dive_2");
  });

  it("says nothing over a purged trip's own notice", () => {
    const { result } = handlerWith({ purged: true });
    act(() => result.current.handler(null));
    expect(result.current.message).toBe("");
  });
});
