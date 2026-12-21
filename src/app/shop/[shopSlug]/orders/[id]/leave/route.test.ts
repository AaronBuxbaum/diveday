import { beforeEach, describe, expect, it, vi } from "vitest";
import { commitCounterPaymentHold } from "@/db/money/counter-payment-hold";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { anOrder } from "@/test/diver-money";
import { EMPTY_DB } from "@/test/sentinel-db";
import { POST } from "./route";
import "@/test/harness";
import { getDb } from "@/db/client";
import { signInAtFakeGate } from "@/test/fake-session";

vi.mock("@/db/shop-setup/shops", () => ({
  getShopById: vi.fn(async () => ({ id: "shop-1", slug: "blue-mantis" })),
}));
vi.mock("@/db/money/counter-payment-hold", () => ({ commitCounterPaymentHold: vi.fn() }));
vi.mock("@/features/shop-setup/integrations", () => ({
  dispatchIntegrationsAfterResponse: vi.fn(),
}));
vi.mock("@/features/accounts/step-up", () => ({ hasRequiredStepUp: vi.fn() }));

const HELD = "00000000-0000-4000-8000-000000000002";
const ORDER = "00000000-0000-4000-8000-000000000001";
const URL_ = `http://localhost/shop/blue-mantis/orders/${ORDER}/leave`;

function post(init: { origin?: string; heldId?: string; slug?: string } = {}) {
  const request = new Request(URL_, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "127.0.0.1:3000",
      origin: init.origin ?? "http://127.0.0.1:3000",
    },
    body: JSON.stringify({ heldId: init.heldId ?? HELD }),
  });
  return POST(request, {
    params: Promise.resolve({ shopSlug: init.slug ?? "blue-mantis", id: ORDER }),
  });
}

/**
 * **The order page left inside a counter payment's hold** (dde-a F2): recorded as the page goes,
 * behind the release action's own gate.
 */
beforeEach(() => {
  signInAtFakeGate("captain", { personId: "p-1", shop: { id: "shop-1" } });
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});

describe("POST orders/[id]/leave", () => {
  it("records the hold for a staffer of this shop with the money step-up", async () => {
    vi.mocked(hasRequiredStepUp).mockResolvedValueOnce(true);
    vi.mocked(commitCounterPaymentHold).mockResolvedValueOnce({
      status: "done",
      orderId: ORDER,
      outcome: {
        kind: "counter_payment",
        demo: true,
        outcome: { ok: true, order: anOrder({ id: ORDER }) },
      },
    });
    expect((await post()).status).toBe(204);
    expect(commitCounterPaymentHold).toHaveBeenCalledWith(expect.anything(), {
      shopId: "shop-1",
      heldId: HELD,
    });
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalled();
  });

  it("refuses another site's POST before anything is read", async () => {
    vi.mocked(commitCounterPaymentHold).mockClear();
    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect(commitCounterPaymentHold).not.toHaveBeenCalled();
  });

  it("records money coming in without a step-up (issue 4063)", async () => {
    vi.mocked(hasRequiredStepUp).mockResolvedValueOnce(false);
    vi.mocked(commitCounterPaymentHold).mockResolvedValueOnce({
      status: "done",
      orderId: ORDER,
      outcome: {
        kind: "counter_payment",
        demo: true,
        outcome: { ok: true, order: anOrder({ id: ORDER }) },
      },
    });
    expect((await post()).status).toBe(204);
  });

  it("answers another shop's slug or a malformed id with nothing done", async () => {
    vi.mocked(commitCounterPaymentHold).mockClear();
    expect((await post({ slug: "other-shop" })).status).toBe(404);
    expect((await post({ heldId: "not-a-uuid" })).status).toBe(400);
    expect(commitCounterPaymentHold).not.toHaveBeenCalled();
  });
});
