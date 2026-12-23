import { beforeEach, describe, expect, it, vi } from "vitest";
import { nowDate } from "@/lib/time/clock";
import { EMPTY_DB } from "@/test/sentinel-db";

vi.mock("@/features/after-the-dive/recap/recap-dock.store", async (actual) => ({
  ...(await actual<typeof import("@/features/after-the-dive/recap/recap-dock.store")>()),
  readDockEvidence: vi.fn(),
}));
vi.mock("@/features/after-the-dive/recap/store", () => ({
  getRecapPageState: vi.fn(async () => ({ kind: "recap" })),
}));

const recapDock = await import("@/features/after-the-dive/recap/recap-dock.store");
const recap = await import("@/features/after-the-dive/recap/store");
const { readAfterTheDive } = await import("./after-dive-reads");

const db = EMPTY_DB;
const HOUR_MS = 60 * 60 * 1000;

function read(endsAgoHours: number, rollCall: "boarded" | "not_boarded" | null, uncounted = false) {
  vi.mocked(recapDock.readDockEvidence).mockResolvedValue({
    notBoarded: new Set(rollCall === "not_boarded" ? ["booking"] : []),
    boarded: new Set(rollCall === "boarded" ? ["booking"] : []),
    neverCounted: new Set(uncounted ? ["booking"] : []),
  });
  return readAfterTheDive(db, {
    shopId: "shop",
    tripId: "trip",
    endsAt: new Date(nowDate().getTime() - endsAgoHours * HOUR_MS),
    bookingId: "booking",
    identityHeld: false,
  });
}

beforeEach(() => vi.clearAllMocks());

describe("readAfterTheDive's recap read", () => {
  it("never reads the recap between the boat coming home and the floor when no roll call was kept", async () => {
    const afterDive = await read(2, null);
    expect(afterDive.afterTheDive).toBe(false);
    expect(recap.getRecapPageState).not.toHaveBeenCalled();
  });

  it("reads the recap once the roll call says boarded, before the floor", async () => {
    const afterDive = await read(2, "boarded");
    expect(afterDive.afterTheDive).toBe(true);
    expect(recap.getRecapPageState).not.toHaveBeenCalled();
    expect((await afterDive.recap()).kind).toBe("recap");
    expect(recap.getRecapPageState).toHaveBeenCalledTimes(1);
  });

  it("starts the recap beside the roll call past the floor, and reads it once", async () => {
    const afterDive = await read(6, null);
    expect(recap.getRecapPageState).toHaveBeenCalledTimes(1);
    // The recap is handed the afterglow's own dock read rather than asking again.
    expect(recapDock.readDockEvidence).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recap.getRecapPageState).mock.calls[0]?.[4]).toBeInstanceOf(Promise);
    expect(afterDive.afterTheDive).toBe(true);
    await afterDive.recap();
    expect(recap.getRecapPageState).toHaveBeenCalledTimes(1);
  });

  // A diver the crew left at the dock stays on the thread, so the no-show card
  // (`NoShowCard`, reached only from the afterglow branch) never names them.
  it("keeps a diver the crew left at the dock off the afterglow, past the floor too", async () => {
    expect((await read(2, "not_boarded")).afterTheDive).toBe(false);
    expect((await read(30, "not_boarded")).afterTheDive).toBe(false);
  });

  // Issue #3822: the crew counted everyone else and never tapped this diver.
  it("keeps a diver nobody counted off the afterglow on a counted departure, past the floor too", async () => {
    expect((await read(6, null, true)).afterTheDive).toBe(false);
    expect((await read(30, null, true)).afterTheDive).toBe(false);
    // And the speculative recap read is still only a read: the page never turns.
    expect((await read(30, null, false)).afterTheDive).toBe(true);
  });

  it("lets the dock's word outrank the uncounted flag", async () => {
    expect((await read(2, "boarded", true)).afterTheDive).toBe(true);
  });

  it("never reads anything for a boat still out", async () => {
    const afterDive = await read(-2, null);
    expect(afterDive.afterTheDive).toBe(false);
    expect(recapDock.readDockEvidence).not.toHaveBeenCalled();
    expect(recap.getRecapPageState).not.toHaveBeenCalled();
  });
});
