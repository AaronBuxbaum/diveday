// @vitest-environment node

import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acknowledgeFlySafeFollowUp } from "@/db/safety/fly-safe-correction";
import { signInAtFakeGate } from "@/test/fake-session";
import { EMPTY_DB } from "@/test/sentinel-db";
import { acknowledgeFlySafeAction } from "./fly-safe-follow-up-actions";
import "@/test/harness";
import { getDb } from "@/db/client";

vi.mock("@/db/safety/fly-safe-correction", () => ({ acknowledgeFlySafeFollowUp: vi.fn() }));

const shopId = "11111111-1111-4111-8111-111111111111";
const actorPersonId = "22222222-2222-4222-8222-222222222222";
const tripId = "33333333-3333-4333-8333-333333333333";
const bookingId = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});

describe("flying guidance acknowledgement", () => {
  it("records the signed-in actor", async () => {
    signInAtFakeGate("captain", { personId: actorPersonId, shop: { id: shopId, slug: "reef" } });
    await acknowledgeFlySafeAction({ tripId, bookingId, fingerprint: "a".repeat(64) });
    // Today and the follow-up's own trip, whose Wrapped up lists it.
    expect(revalidatePath).toHaveBeenCalledWith("/shop/reef");
    expect(revalidatePath).toHaveBeenCalledWith(`/shop/reef/trips/${tripId}`);
    expect(acknowledgeFlySafeFollowUp).toHaveBeenCalledWith(
      {},
      { shopId, actorPersonId, bookingId, fingerprint: "a".repeat(64) },
    );
  });
  it("rejects an invalid acknowledgement token", async () => {
    signInAtFakeGate("captain", { personId: actorPersonId, shop: { id: shopId, slug: "reef" } });
    vi.mocked(acknowledgeFlySafeFollowUp).mockClear();
    await acknowledgeFlySafeAction({ tripId, bookingId, fingerprint: "invalid" });
    expect(acknowledgeFlySafeFollowUp).not.toHaveBeenCalled();
  });
});
