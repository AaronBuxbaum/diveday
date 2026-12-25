import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FailedRefund, OwedCancellationRefund } from "@/db/platform/unfinished";
import { staffTranslator } from "@/i18n/staff-messages";

vi.mock("../actions", () => ({
  matchStripeRefundAction: vi.fn(),
  refundPaidAfterCloseAction: vi.fn(),
}));
vi.mock("../owed-money-actions", () => ({
  keepCancelledSeatMoneyAction: vi.fn(),
  markOwedCancellationReturnedAction: vi.fn(),
  refundFailedRefundAgainAction: vi.fn(),
  refundOwedCancellationAction: vi.fn(),
}));

const { MoneyOwedQueues } = await import("./OwedMoneyQueues");

const empty: ComponentProps<typeof MoneyOwedQueues>["queues"] = {
  owedRefunds: [],
  owedCancellationRefunds: [],
  paidAfterClose: [],
  unattributedRefunds: [],
  failedRefunds: [],
};
const shared = { shopSlug: "blue-mantis", timeZone: "America/New_York", locale: "en-US" };
const startsAt = new Date("2026-12-20T13:00:00Z");

function render(queues: Partial<typeof empty>, locale = "en-US") {
  return renderToStaticMarkup(
    <MoneyOwedQueues
      queues={{ ...empty, ...queues }}
      {...shared}
      locale={locale}
      t={staffTranslator(locale)}
    />,
  );
}

describe("Money that needs you", () => {
  it("renders nothing while every queue is empty", () => {
    expect(render({})).toBe("");
  });

  const parkedRefund: (typeof empty)["unattributedRefunds"][number] = {
    intentId: "i1",
    checkoutId: "c1",
    amountCents: 2_500,
    currency: "usd",
    chargeId: null,
    refundedAt: startsAt,
    tripId: "t1",
    tripTitle: "Molasses Reef",
    tripStartsAt: startsAt,
    seats: [],
    cancelledSeats: [],
    cameBackCents: 3_000,
  };

  it("offers the failed refund a new one was made for, only where one came back", () => {
    const html = render({ unattributedRefunds: [parkedRefund] });
    expect(html).toContain('name="failedRefund" value="yes"');
    expect(html).toContain("Failed refund sent again · $30.00");
    const none = render({ unattributedRefunds: [{ ...parkedRefund, cameBackCents: 0 }] });
    expect(none).not.toContain("failedRefund");
  });

  const owedSeat: OwedCancellationRefund = {
    bookingId: "b1",
    tripId: "t1",
    tripTitle: "Molasses Reef",
    tripStartsAt: startsAt,
    diverName: "Ana Ruiz",
    amountCents: 24_000,
    currency: "usd",
    byCard: false,
    reason: "counter_payment",
    cancelledBy: "diver",
    since: startsAt,
  };

  it("lists a canceled diver's owed money with one way to return it and one to keep it", () => {
    const html = render({ owedCancellationRefunds: [owedSeat] });
    expect(html).toContain("Money that needs you");
    expect(html).toContain("Ana Ruiz");
    expect(html).toContain("$240.00");
    expect(html).toContain("Owed back");
    expect(html).toContain("the diver canceled");
    expect(html).toContain("paid at the counter");
    expect(html).toContain("I gave it back");
    expect(html).toContain("Keep it");
  });

  it("asks for a decision, not a refund, on a trip with no cancel window", () => {
    const html = render({
      owedCancellationRefunds: [{ ...owedSeat, reason: "no_policy" }],
    });
    expect(html).toContain("Decide: refund or keep");
    expect(html).toContain("the trip has no cancel window");
    expect(html).not.toContain("Owed back");
    expect(html).not.toContain("didn’t go through");
  });

  it("says the shop removed a turned-away diver, and never that they canceled", () => {
    const html = render({
      owedCancellationRefunds: [{ ...owedSeat, reason: "turned_away", cancelledBy: "shop" }],
    });
    expect(html).toContain("Decide: refund or keep");
    expect(html).toContain("the shop removed them");
    expect(html).toContain("turned away at the desk");
    expect(html).not.toContain("the diver canceled");
  });

  it("says the card refund failed only when one was tried", () => {
    const tried = render({
      owedCancellationRefunds: [{ ...owedSeat, byCard: true, reason: "refund_failed" }],
    });
    expect(tried).toContain("the card refund didn’t go through");
    expect(tried).toContain("Refund to card");
    const notTried = render({
      owedCancellationRefunds: [{ ...owedSeat, byCard: true, reason: "card_not_sent" }],
    });
    expect(notTried).not.toContain("didn’t go through");
    expect(render({ owedCancellationRefunds: [owedSeat] }, "es-ES")).toContain(
      "Hay que devolverlo",
    );
  });

  it("says why a refund failed and offers to send it again", () => {
    const failed: FailedRefund = {
      id: "f1",
      orderId: "o1",
      checkoutId: null,
      tripId: null,
      tripTitle: null,
      diverNames: ["Ben Ode"],
      amountCents: 9_000,
      currency: "usd",
      failureReason: "expired_or_canceled_card",
      failedAt: startsAt,
    };
    const html = render({ failedRefunds: [failed] });
    expect(html).toContain("the card expired or was canceled");
    expect(html).toContain("Refund again");
    expect(render({ failedRefunds: [{ ...failed, failureReason: "something_new" }] })).toContain(
      "Stripe gave no reason",
    );
    expect(render({ failedRefunds: [failed] }, "es-ES")).toContain("Reembolsar de nuevo");
  });
});
