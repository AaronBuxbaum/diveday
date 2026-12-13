import { describe, expect, it, vi } from "vitest";
import { getTripRoster } from "@/db/trips/trips";
import { listRollCallGaps } from "@/features/boarding/roll-call-gaps";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { getTripManifest, recordCrewRollCall, recordRollCall } from "./manifests";
import { capturedBasis } from "./manifests.test-support";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

/**
 * ADR 20260828-a-missing-diver-gets-a-sentence. The note was deleted outright
 * in 2026-08 and came back narrowed, because a roll call that records *that* a
 * diver did not come back and never *what happened to them* leaves an
 * unexplained red mark on the document an investigator reads.
 *
 * What is pinned here is the narrowing, since that is the whole of the
 * decision: the sentence exists at an after-dive checkpoint and nowhere else,
 * and the writer enforces it rather than trusting the surface that posted it.
 */
describe("a roll-call note is kept where a person can be unaccounted for", () => {
  it("writes what the crew observed on an after-dive result", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      note: "  Surfaced 200 m north, picked up by Reef Runner at 14:31.  ",
    });
    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    // Trimmed, and reaching the surface through the ordinary manifest read —
    // the same path the row, the offline copy and the departure log take.
    expect(diver?.rollCall?.note).toBe("Surfaced 200 m north, picked up by Reef Runner at 14:31.");
  });

  it("drops a note posted against a departure result", async () => {
    // At the dock `not_boarded` means "never left", which is clerical and has
    // never needed a sentence — so no surface offers a box there, and a
    // hand-crafted post does not get to put free text on the append-only
    // safety trail either.
    const { db, shop, reef, booking, staff } = await manifestContext();
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "departure",
      note: "should not be written",
    });
    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    expect(diver?.rollCall?.state).toBe("not_boarded");
    expect(diver?.rollCall?.note).toBeNull();
  });

  it("drops a note on an ordinary boarded tap, where nobody is unaccounted for", async () => {
    // The hole the first cut of this left: enforcing only the checkpoint let a
    // note ride the common after-dive "everybody came back" tap onto the
    // append-only trail from any surface that offered a box.
    const { db, shop, reef, booking, staff } = await manifestContext();
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      checkpoint: "after_dive_1",
      note: "should not be written",
    });
    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    expect(diver?.rollCall?.state).toBe("boarded");
    expect(diver?.rollCall?.note).toBeNull();
  });

  it("keeps the sighting that takes a stated alarm back", async () => {
    // The other half of the same rule, and the reason it reads the row rather
    // than the payload: this `boarded` is the retraction of a standing "did
    // not come back", which is the observation most worth recording.
    const { db, shop, reef, booking, staff } = await manifestContext();
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
    });
    const shown = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.divers.find(
      (row) => row.bookingId === booking.booking.id,
    );
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      ...capturedBasis(shown?.rollCallContext),
      checkpoint: "after_dive_1",
      note: "Eyes on her at the ladder, came up 200 m north.",
    });
    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    expect(diver?.rollCall?.state).toBe("boarded");
    expect(diver?.rollCall?.note).toBe("Eyes on her at the ladder, came up 200 m north.");
  });

  it("leaves an ordinary result with nothing to say", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      checkpoint: "after_dive_1",
    });
    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    expect(diver?.rollCall?.state).toBe("boarded");
    expect(diver?.rollCall?.note).toBeNull();
  });
});

/**
 * DOM-H3. The manifest and the Today work queue read the same roll-call rows
 * and used to reach opposite conclusions from them: Today raised a
 * top-severity `roll_call_missing_diver` row while the manifest printed "Roll
 * call complete ✦" for the same boat, because `carryForwardNotBoarded` treated
 * an after-dive `not_boarded` as an accounted-for record.
 *
 * Two safety surfaces disagreeing about whether everyone is out of the water is
 * worse than either being wrong alone, so this asserts the agreement directly
 * rather than each side's rule in isolation.
 */
describe("the manifest and Today agree about who is still in the water (DOM-H3)", () => {
  async function afterDiveContext() {
    const context = await manifestContext();
    const { db, shop, reef, staff } = context;
    const roster = await getTripRoster(db, shop.id, reef.id);
    expect(roster.length).toBeGreaterThan(1);
    // Board everyone after dive one — a head count, so readiness never refuses
    // — and leave exactly one diver marked as not back aboard.
    for (const entry of roster) {
      const outcome = await recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: entry.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        checkpoint: "after_dive_1",
      });
      if (!outcome.ok) throw new Error(`could not board a diver: ${outcome.reason}`);
    }
    // The crew half is satisfied first, so the *only* thing that can hold this
    // checkpoint open below is the diver who has not come back.
    for (const member of (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.crew ??
      []) {
      const crewOutcome = await recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        personId: member.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        checkpoint: "after_dive_1",
      });
      if (!crewOutcome.ok) throw new Error(`could not account for crew: ${crewOutcome.reason}`);
    }
    // Just after the boat ties up: home, and well inside the dock-work window.
    const now = new Date(reef.endsAt.getTime() + 60_000);
    return { ...context, missing: roster[0], now };
  }

  it("holds the checkpoint open and raises the missing-diver row for the same trip", async () => {
    const { db, shop, reef, staff, missing, now } = await afterDiveContext();
    if (!missing) throw new Error("roster missing");

    // Everything closed before anyone says otherwise.
    const closed = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(closed?.completeness).toMatchObject({ complete: true, reason: null });
    expect(
      (await listRollCallGaps(db, shop.id, now)).some(
        (gap) => gap.tripId === reef.id && gap.reason === "missing_diver",
      ),
    ).toBe(false);

    // One diver did not come back from dive one.
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: missing.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "after_dive_1",
      }),
    ).resolves.toMatchObject({ ok: true });

    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    // Every diver has a result, so the old `awaiting === 0` rule called this
    // complete — which is exactly the screen that contradicted Today.
    expect(manifest?.summary.awaiting).toBe(0);
    expect(manifest?.summary.notBackAboard).toBe(1);
    expect(manifest?.summary.unaccountedFor).toBe(1);
    expect(manifest?.completeness).toMatchObject({
      complete: false,
      diversAccountedFor: false,
      crewAccountedFor: true,
      reason: "divers_not_back_aboard",
    });

    const gap = (await listRollCallGaps(db, shop.id, now)).find(
      (entry) => entry.tripId === reef.id && entry.reason === "missing_diver",
    );
    expect(gap).toBeDefined();
    expect(gap?.diveNumber).toBe(1);
    expect(gap?.uncounted).toBe(1);
    // The agreement itself, stated as one assertion: the manifest cannot read
    // closed while Today is alarming about the same boat.
    expect(manifest?.completeness.complete).toBe(gap === undefined);
  });

  it("does not let the missing diver's result close dive two either", async () => {
    const { db, shop, reef, staff, missing, now } = await afterDiveContext();
    if (!missing) throw new Error("roster missing");
    await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: missing.booking.id,
      recordedByPersonId: staff.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
    });

    // Nothing carries forward from an after-dive result: dive two has to ask
    // again rather than inheriting "not boarded" as a settled answer.
    const diveTwo = await getTripManifest(db, shop.id, reef.id, "after_dive_2");
    const diverAtDiveTwo = diveTwo?.divers.find((entry) => entry.bookingId === missing.booking.id);
    expect(diverAtDiveTwo?.rollCall).toBeUndefined();
    expect(diveTwo?.completeness).toMatchObject({ reason: "divers_awaiting" });
    expect(diveTwo?.completeness.complete).toBe(false);
    // And Today still has the boat.
    expect((await listRollCallGaps(db, shop.id, now)).some((gap) => gap.tripId === reef.id)).toBe(
      true,
    );
  });

  it("still carries a departure not-boarded forward as a diver who is accounted for", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    const roster = await getTripRoster(db, shop.id, reef.id);
    const ashore = roster[0];
    if (!ashore) throw new Error("roster missing");
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: ashore.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "departure",
      }),
    ).resolves.toMatchObject({ ok: true });

    // "Never left the dock" is benign and correctly true of every later
    // checkpoint — this half of carry-forward is unchanged.
    for (const checkpoint of ["after_dive_1", "after_dive_2"] as const) {
      const manifest = await getTripManifest(db, shop.id, reef.id, checkpoint);
      const diver = manifest?.divers.find((entry) => entry.bookingId === ashore.booking.id);
      expect(diver?.rollCall).toMatchObject({ state: "not_boarded", implied: true });
      // Carried, so not a missing diver and not an awaiting one either.
      expect(manifest?.summary.notBackAboard).toBe(0);
    }
  });
});
