import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { signInAtFakeGate } from "@/test/fake-session";
import { SENTINEL_DB } from "@/test/sentinel-db";
import "@/test/harness";
import {
  answerSnagAction,
  crewRollCallAction,
  noteSnagAction,
  preDepartureCheckAction,
  rollCallAction,
  setTripStageAction,
} from "./actions";
import { recordDeckCountAction } from "./deck-count-action";
import { recordDiveParticipationAction } from "./dive-participation-action";

const thrown = vi.hoisted(() => {
  const cause = Object.assign(new Error("Ana Reyes"), { code: "57014" });
  return vi.fn(async () => {
    throw new Error("Failed query: params: Ana Reyes, seizure on dive 2", { cause });
  });
});

vi.mock("@/db/boarding/manifests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/boarding/manifests")>()),
  recordRollCall: thrown,
  recordCrewRollCall: thrown,
}));
vi.mock("@/db/boarding/pre-departure-check", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/boarding/pre-departure-check")>()),
  recordPreDepartureCheck: thrown,
}));
vi.mock("@/features/crew-and-boats/boat-snags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/crew-and-boats/boat-snags")>()),
  noteSnag: thrown,
  answerSnag: thrown,
}));
vi.mock("@/features/trips/trip-stages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/trips/trip-stages")>()),
  recordTripStage: thrown,
}));
vi.mock("@/features/boarding/deck-counts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/boarding/deck-counts")>()),
  recordDeckCount: thrown,
}));
vi.mock("@/features/after-the-dive/dive-participation", () => ({
  recordDiveParticipation: thrown,
}));

const ID = "00000000-0000-4000-8000-0000000000b1";
const SHOP_ID = "00000000-0000-4000-8000-000000000001";
const tripId = "00000000-0000-4000-8000-0000000000aa";
const trip = { tripId };
const checkpoint = { tripId, checkpoint: "after_dive_1" } as const;
const tryAgain = { ok: false, reason: "error" };
const keptOnThePhone = { ok: false, reason: "unanswered" };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const errors = vi.spyOn(console, "error");

beforeEach(() => {
  errors.mockReset().mockImplementation(() => {});
  thrown.mockClear();
  vi.mocked(revalidatePath).mockClear();
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  signInAtFakeGate("captain", {
    personId: "00000000-0000-4000-8000-0000000000c1",
    shop: { id: SHOP_ID, slug: "blue-mantis" },
  });
});

describe("a manifest write that throws", () => {
  it.each([
    [
      "roll_call",
      "safety_action.failed",
      () => rollCallAction(checkpoint, null, form({ bookingId: ID, status: "boarded" })),
      keptOnThePhone,
    ],
    [
      "crew_roll_call",
      "safety_action.failed",
      () => crewRollCallAction(checkpoint, null, form({ personId: ID, status: "boarded" })),
      keptOnThePhone,
    ],
    [
      "deck_count",
      "safety_action.failed",
      () => recordDeckCountAction(checkpoint, null, form({ counted: "12" })),
      tryAgain,
    ],
    [
      "pre_departure_check",
      "safety_action.failed",
      () => preDepartureCheckAction(trip, null, form({ checklistItemId: ID, status: "checked" })),
      tryAgain,
    ],
    [
      "dive_participation",
      "action.failed",
      () =>
        recordDiveParticipationAction(checkpoint, form({ bookingId: ID, participation: "dived" })),
      { ok: false },
    ],
    [
      "snag_note",
      "action.failed",
      () => noteSnagAction(trip, null, form({ checklistItemId: ID, note: "VHF crackles" })),
      tryAgain,
    ],
    [
      "snag_answer",
      "action.failed",
      () => answerSnagAction(trip, null, form({ snagId: ID, answer: "fixed" })),
      tryAgain,
    ],
    [
      "trip_stage",
      "action.failed",
      () => setTripStageAction(trip, null, form({ stage: "surface" })),
      tryAgain,
    ],
  ])(
    "%s answers the crew as before and leaves one line with no words from the error",
    async (action, event, tap, answer) => {
      await expect(tap()).resolves.toEqual(answer);
      expect(thrown).toHaveBeenCalledOnce();
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(errors).toHaveBeenCalledOnce();
      const line = String(errors.mock.calls[0]?.[0]);
      expect(JSON.parse(line)).toMatchObject({
        event,
        level: "error",
        action,
        shopId: SHOP_ID,
        tripId,
        errorCode: "57014",
      });
      expect(line).not.toMatch(/Ana|seizure|VHF/);
    },
  );
});
