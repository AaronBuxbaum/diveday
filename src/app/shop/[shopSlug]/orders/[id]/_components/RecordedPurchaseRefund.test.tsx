import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OrderStatus } from "@/db/schema";
import { staffTranslator } from "@/i18n/staff-messages";
import { aCounterPaidOrder } from "@/test/diver-money";
import { RecordedPurchaseRefund } from "./RecordedPurchaseRefund";

const t = staffTranslator("en-US");

function offersRefund(status: OrderStatus, amountPaidCents: number, canRefund = true) {
  return renderToStaticMarkup(
    RecordedPurchaseRefund({
      order: aCounterPaidOrder({
        status,
        amountPaidCents,
        stripeInvoiceId: null,
        counterReceipt: {
          taxCents: 0,
          taxKnown: true,
          tipCents: 0,
          passThroughCents: 0,
          reference: null,
        },
      }),
      history: [],
      canRefund,
      locale: "en-US",
      timezone: "UTC",
      t,
    }),
  ).includes(t("orders.purchase.refundTitle"));
}

describe("the refund form on a recorded purchase", () => {
  it.each([
    ["paid", 9_500, true],
    ["partly_refunded", 4_750, true],
    ["paid", 0, false],
    ["refunded", 0, false],
    ["open", 9_500, false],
    ["void", 9_500, false],
    ["uncollectible", 9_500, false],
  ] as const)("on a %s order holding %s is offered: %s", (status, cents, offered) => {
    expect(offersRefund(status, cents)).toBe(offered);
  });

  it("is not offered to a person who may not refund", () => {
    expect(offersRefund("paid", 9_500, false)).toBe(false);
  });
});
