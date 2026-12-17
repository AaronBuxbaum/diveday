import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { recordDiveParticipation } from "@/features/after-the-dive/dive-participation";
import { Redirected, redirectedTo } from "@/test/harness";
import { recordDiveParticipationAction } from "./dive-participation-action";

vi.mock("@/features/after-the-dive/dive-participation", () => ({
  recordDiveParticipation: vi.fn(),
}));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));

const SHOP_ID = "00000000-0000-4000-8000-000000000001";
const PERSON_ID = "00000000-0000-4000-8000-0000000000c1";
const TRIP_ID = "00000000-0000-4000-8000-0000000000aa";
const SEAT = "00000000-0000-4000-8000-0000000000b1";
const ctx = { tripId: TRIP_ID, checkpoint: "after_dive_2" } as const;

/** The seat and its note, as the person sheet posts them. */
function note(bookingId: string, participation: string): FormData {
  const form = new FormData();
  form.set("bookingId", bookingId);
  form.set("participation", participation);
  return form;
}

/** Issue #4307: the action re-proves everything on the server and says only ok or not. */
beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue({ db: "handle" } as never);
});

describe("recordDiveParticipationAction", () => {
  beforeEach(() => {
    vi.mocked(recordDiveParticipation).mockReset();
    vi.mocked(revalidatePath).mockClear();
    vi.mocked(requireStaffSession).mockReset();
    vi.mocked(requireStaffSession).mockResolvedValue({
      user: { shopId: SHOP_ID, personId: PERSON_ID, shopSlug: "blue-mantis" },
    } as never);
  });

  it("writes the note for the dive the checkpoint follows, as the session's staffer and shop", async () => {
    vi.mocked(recordDiveParticipation).mockResolvedValue({ ok: true });
    await expect(recordDiveParticipationAction(ctx, note(SEAT, "sat_out"))).resolves.toEqual({
      ok: true,
    });
    expect(recordDiveParticipation).toHaveBeenCalledWith(
      { db: "handle" },
      {
        shopId: SHOP_ID,
        tripId: TRIP_ID,
        bookingId: SEAT,
        diveNumber: 2,
        participation: "sat_out",
        recordedByPersonId: PERSON_ID,
      },
    );
    expect(revalidatePath).toHaveBeenCalledOnce();
  });

  it("turns away a caller who is not this shop's staff before any write", async () => {
    vi.mocked(requireStaffSession).mockRejectedValue(new Redirected("/sign-in"));
    expect(
      await redirectedTo(() => recordDiveParticipationAction(ctx, note(SEAT, "sat_out"))),
    ).toBe("/sign-in");
    expect(recordDiveParticipation).not.toHaveBeenCalled();
  });

  for (const [what, args, checkpoint] of [
    ["a seat that is not an id", ["not-an-id", "sat_out"], "after_dive_2"],
    ["a state it does not know", [SEAT, "maybe"], "after_dive_2"],
    ["the dock, which has no dive", [SEAT, "sat_out"], "departure"],
  ] as const) {
    it(`refuses ${what} without touching the store`, async () => {
      await expect(
        recordDiveParticipationAction({ ...ctx, checkpoint }, note(args[0], args[1])),
      ).resolves.toEqual({ ok: false });
      expect(recordDiveParticipation).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  for (const reason of ["seat_not_found", "dive_invalid", "trip_not_found", "staff_not_found"]) {
    it(`says not ok when the store refuses with ${reason}, and refreshes nothing`, async () => {
      vi.mocked(recordDiveParticipation).mockResolvedValue({ ok: false, reason } as never);
      await expect(recordDiveParticipationAction(ctx, note(SEAT, "dived"))).resolves.toEqual({
        ok: false,
      });
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  it("says not ok, never a crash page, when the write throws", async () => {
    vi.mocked(recordDiveParticipation).mockRejectedValue(new Error("lock timeout"));
    await expect(recordDiveParticipationAction(ctx, note(SEAT, "dived"))).resolves.toEqual({
      ok: false,
    });
  });
});
