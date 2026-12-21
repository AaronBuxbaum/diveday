// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { PREP_SECTION_ID } from "@/lib/trips/element-id";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";
import { releaseGearUnitAction, returnTripGearSetAction } from "./actions";

/** **A gear form that fails its checks lands back where it was, saying so**. */

const tripId = "33333333-3333-4333-8333-333333333333";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

afterEach(() => vi.clearAllMocks());

beforeEach(() => {
  signInAtFakeGate("captain", { shop: { id: "shop", slug: "reef" } });
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});

describe("a refused gear form", () => {
  it("returns to the departure's packing list with the refusal", async () => {
    expect(
      await redirectedTo(() => releaseGearUnitAction(form({ tripId, reservationId: "nope" }))),
    ).toBe(`/shop/reef/trips/${tripId}/prep?notice=invalid#${PREP_SECTION_ID}`);
    expect(await redirectedTo(() => returnTripGearSetAction(form({ tripId })))).toBe(
      `/shop/reef/trips/${tripId}/prep?notice=invalid#${PREP_SECTION_ID}`,
    );
  });

  it("falls back to the register when the post names no departure", async () => {
    expect(await redirectedTo(() => releaseGearUnitAction(form({ reservationId: "nope" })))).toBe(
      "/shop/reef/gear?notice=invalid",
    );
  });
});
