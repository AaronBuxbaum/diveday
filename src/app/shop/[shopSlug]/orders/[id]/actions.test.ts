import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { personRoles, shops } from "@/db/schema";
import { ALL_ROLES } from "@/lib/accounts/authz";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import { anOrder } from "@/test/diver-money";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

/**
 * The order page's three Stripe-invoice doors.
 */

vi.mock("@/features/accounts/step-up", () => ({
  hasRequiredStepUp: vi.fn(async () => true),
}));
vi.mock("@/features/accounts/security-step-up", () => ({
  stepUpChallengeUrl: vi.fn(() => "/step-up"),
}));
vi.mock("@/db/money/orders", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/orders")>();
  return {
    ...actual,
    refreshOrderStatus: vi.fn(),
    voidOrder: vi.fn(),
    refundOrder: vi.fn(),
  };
});

vi.mock("@/features/shop-setup/integrations", () => ({
  dispatchIntegrationsAfterResponse: vi.fn(),
}));

import { refreshOrderStatus, refundOrder, voidOrder } from "@/db/money/orders";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { signInAsPerson } from "@/test/harness";
import { refreshAction, refundAction, voidAction } from "./actions";

const ORDER_ID = "00000000-0000-4000-8000-000000000001";

async function as(email: string, { demo }: { demo: boolean }) {
  const { db, shop } = ctx;
  await db.update(shops).set({ isDemo: demo }).where(eq(shops.id, shop.id));
  const personId = await seededStaffPersonId(db, shop.id, email);
  await signInAsPerson(personId);
  return { back: shopPath(shop.slug, "orders", ORDER_ID) };
}

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe("the order page's Stripe doors on a demo shop", () => {
  it("refuses refresh and void before any Stripe call", async () => {
    const { back } = await as(SEEDED_OWNER_EMAIL, { demo: true });
    expect(await redirectedTo(() => refreshAction(form({ orderId: ORDER_ID })))).toBe(
      noticeUrl(back, "demo-disabled"),
    );
    expect(await redirectedTo(() => voidAction(form({ orderId: ORDER_ID })))).toBe(
      noticeUrl(back, "demo-disabled"),
    );
    expect(refreshOrderStatus).not.toHaveBeenCalled();
    expect(voidOrder).not.toHaveBeenCalled();
  });

  it("refuses an owner's refund before any Stripe call", async () => {
    const { back } = await as(SEEDED_OWNER_EMAIL, { demo: true });
    expect(await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })))).toBe(
      noticeUrl(back, "demo-disabled"),
    );
    expect(refundOrder).not.toHaveBeenCalled();
  });
});

describe("refunding", () => {
  it("is refused to crew against live roles, before the demo guard", async () => {
    const { back } = await as(SEEDED_CAPTAIN_EMAIL, { demo: false });
    expect(await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })))).toBe(
      noticeUrl(back, "not-authorized"),
    );
    expect(refundOrder).not.toHaveBeenCalled();
  });

  it("refuses a typed amount that is not a number", async () => {
    const { back } = await as(SEEDED_OWNER_EMAIL, { demo: false });
    expect(
      await redirectedTo(() => refundAction(form({ orderId: ORDER_ID, amountMajor: "ten" }))),
    ).toBe(noticeUrl(back, "refund-invalid-amount"));
    expect(refundOrder).not.toHaveBeenCalled();
  });

  it("comes back from the step-up with the amount the staffer typed (issue 4063)", async () => {
    const { back } = await as(SEEDED_OWNER_EMAIL, { demo: false });
    vi.mocked(hasRequiredStepUp).mockResolvedValueOnce(false);
    await redirectedTo(() => refundAction(form({ orderId: ORDER_ID, amountMajor: "12.50" })));
    expect(stepUpChallengeUrl).toHaveBeenCalledWith(
      expect.any(String),
      "money",
      `${back}?refundAmount=12.50`,
    );
    expect(refundOrder).not.toHaveBeenCalled();
  });

  it("names the outcome refundOrder returns", async () => {
    const { back } = await as(SEEDED_OWNER_EMAIL, { demo: false });
    vi.mocked(refundOrder).mockResolvedValueOnce({ status: "in_progress" });
    expect(await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })))).toBe(
      noticeUrl(back, "refund-in-progress"),
    );
  });
});

describe("voiding an open invoice", () => {
  it.each(ALL_ROLES.filter((role) => role !== "diver"))(
    "answers a %s by the rule for raising one, before the step-up",
    async (role) => {
      const { back } = await as(SEEDED_CAPTAIN_EMAIL, { demo: false });
      const captain = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
      await ctx.db.update(personRoles).set({ role }).where(eq(personRoles.personId, captain));
      vi.mocked(hasRequiredStepUp).mockClear();
      vi.mocked(voidOrder).mockClear();
      vi.mocked(voidOrder).mockResolvedValueOnce(anOrder({ id: ORDER_ID, status: "void" }));
      const admitted = ["owner", "manager", "desk"].includes(role);
      expect(await redirectedTo(() => voidAction(form({ orderId: ORDER_ID })))).toBe(
        noticeUrl(back, admitted ? "voided" : "void-failed"),
      );
      expect(voidOrder).toHaveBeenCalledTimes(admitted ? 1 : 0);
      expect(hasRequiredStepUp).toHaveBeenCalledTimes(admitted ? 1 : 0);
      vi.mocked(voidOrder).mockReset();
    },
  );
});

describe("the integrations outbox after an order write", () => {
  it.each([
    ["refresh", refreshAction, refreshOrderStatus, "paid"],
    ["void", voidAction, voidOrder, "void"],
  ] as const)(
    "is drained after a %s that changed the order, and only then",
    async (_, action, write, status) => {
      await as(SEEDED_OWNER_EMAIL, { demo: false });
      vi.mocked(dispatchIntegrationsAfterResponse).mockClear();
      vi.mocked(write).mockResolvedValueOnce(null);
      await redirectedTo(() => action(form({ orderId: ORDER_ID })));
      expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
      vi.mocked(write).mockResolvedValueOnce(anOrder({ id: ORDER_ID, status }));
      await redirectedTo(() => action(form({ orderId: ORDER_ID })));
      expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
    },
  );

  it("is drained after a refund that moved money, and not after one that did not", async () => {
    await as(SEEDED_OWNER_EMAIL, { demo: false });
    vi.mocked(dispatchIntegrationsAfterResponse).mockClear();
    vi.mocked(refundOrder).mockResolvedValueOnce({ status: "in_progress" });
    await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })));
    expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
    vi.mocked(refundOrder).mockResolvedValueOnce({
      status: "refunded",
      order: anOrder({ id: ORDER_ID, status: "refunded" }),
    });
    await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })));
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
  });
});
