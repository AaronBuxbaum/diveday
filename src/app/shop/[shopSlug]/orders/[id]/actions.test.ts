import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { shops } from "@/db/schema";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

/**
 * The order page's three Stripe-invoice doors, which lived inline in `page.tsx` until they moved
 * here. The gates are the contract: refunding is owner/manager work re-read from live roles, and a
 * demo shop never reaches Stripe with its fabricated invoice ids.
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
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

const { getDb } = await import("@/db/client");
const { dispatchIntegrationsAfterResponse } = await import("@/features/shop-setup/integrations");
const { hasRequiredStepUp } = await import("@/features/accounts/step-up");
const { stepUpChallengeUrl } = await import("@/features/accounts/security-step-up");
const { requireStaffSession } = await import("@/features/accounts/session");
const { refreshOrderStatus, refundOrder, voidOrder } = await import("@/db/money/orders");
const { refreshAction, refundAction, voidAction } = await import("./actions");

const ORDER_ID = "00000000-0000-4000-8000-000000000001";

async function as(email: string, { demo }: { demo: boolean }) {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  await db.update(shops).set({ isDemo: demo }).where(eq(shops.id, shop.id));
  const personId = await seededStaffPersonId(db, shop.id, email);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId }),
  );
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
    vi.mocked(refundOrder).mockResolvedValueOnce({ status: "in_progress" } as never);
    expect(await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })))).toBe(
      noticeUrl(back, "refund-in-progress"),
    );
  });
});

describe("the integrations outbox after an order write", () => {
  const settled = { id: ORDER_ID } as never;

  it.each([
    ["refresh", refreshAction, refreshOrderStatus],
    ["void", voidAction, voidOrder],
  ] as const)(
    "is drained after a %s that changed the order, and only then",
    async (_, action, write) => {
      await as(SEEDED_OWNER_EMAIL, { demo: false });
      vi.mocked(dispatchIntegrationsAfterResponse).mockClear();
      vi.mocked(write).mockResolvedValueOnce(null);
      await redirectedTo(() => action(form({ orderId: ORDER_ID })));
      expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
      vi.mocked(write).mockResolvedValueOnce(settled);
      await redirectedTo(() => action(form({ orderId: ORDER_ID })));
      expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
    },
  );

  it("is drained after a refund that moved money, and not after one that did not", async () => {
    await as(SEEDED_OWNER_EMAIL, { demo: false });
    vi.mocked(dispatchIntegrationsAfterResponse).mockClear();
    vi.mocked(refundOrder).mockResolvedValueOnce({ status: "in_progress" } as never);
    await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })));
    expect(dispatchIntegrationsAfterResponse).not.toHaveBeenCalled();
    vi.mocked(refundOrder).mockResolvedValueOnce({
      status: "refunded",
      order: { status: "refunded" },
    } as never);
    await redirectedTo(() => refundAction(form({ orderId: ORDER_ID })));
    expect(dispatchIntegrationsAfterResponse).toHaveBeenCalledTimes(1);
  });
});
