// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/db/safety/fly-safe-correction", () => ({ acknowledgeFlySafeFollowUp: vi.fn() }));

const { acknowledgeFlySafeFollowUp } = await import("@/db/safety/fly-safe-correction");
const { revalidatePath } = await import("next/cache");
const { requireStaffSession } = await import("@/features/accounts/session");
const { acknowledgeFlySafeAction } = await import("./fly-safe-follow-up-actions");
const shopId = "11111111-1111-4111-8111-111111111111";
const actorPersonId = "22222222-2222-4222-8222-222222222222";
const tripId = "33333333-3333-4333-8333-333333333333";
const bookingId = "44444444-4444-4444-8444-444444444444";

describe("flying guidance acknowledgement", () => {
  it("records the signed-in actor", async () => {
    vi.mocked(requireStaffSession).mockResolvedValue({
      user: { shopId, personId: actorPersonId, shopSlug: "reef" },
    } as never);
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
    vi.mocked(acknowledgeFlySafeFollowUp).mockClear();
    await acknowledgeFlySafeAction({ tripId, bookingId, fingerprint: "invalid" });
    expect(acknowledgeFlySafeFollowUp).not.toHaveBeenCalled();
  });
});
