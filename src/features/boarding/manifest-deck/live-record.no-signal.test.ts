// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { appendOfflineRollCall, saveOfflineManifest } from "@/features/boarding/offline";
import { payload } from "@/features/boarding/offline/store.test-support";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import { recordLiveTap } from "./live-record";

vi.mock("@/lib/boarding/background-flush", () => ({ requestBackgroundFlush: vi.fn() }));

const [manifest] = payload.manifests;
const tripId = manifest.trip.id;

afterEach(() => {
  Reflect.deleteProperty(navigator, "onLine");
});

it("does not refresh the live page after a second tap with no signal", async () => {
  await saveOfflineManifest(payload);
  await appendOfflineRollCall(tripId, {
    crewPersonId: manifest.crew[0].id,
    checkpoint: "departure",
    status: "boarded",
  });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  const sentTogether = vi.fn();
  const receipt = await recordLiveTap(
    {
      tripId,
      shopSlug: "blue-mantis",
      checkpoint: "departure",
      subject: { bookingId: manifest.divers[0].bookingId },
      statement: { status: "boarded" },
      clientEventId: "00000000-0000-4000-8000-00000000000a",
      observedEvidenceIds: [],
      context: undefined,
      action: async () => {
        throw new Error("Failed to fetch");
      },
    },
    { refusedLate: vi.fn(), sentTogether },
  );
  expect(receipt).toMatchObject({ ok: true, pending: true });
  await vi.waitFor(() =>
    expect(
      sentTogether.mock.calls.length + vi.mocked(requestBackgroundFlush).mock.calls.length,
    ).toBeGreaterThan(0),
  );
  expect(sentTogether).not.toHaveBeenCalled();
});
