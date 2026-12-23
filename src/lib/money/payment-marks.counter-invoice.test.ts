import { describe, expect, it } from "vitest";
import { addsToHeldMoney, heldAfterDepositReceipt } from "./payment-marks";

const COUNTER = ["cash", "card_machine", "bank_transfer", "other", "room_charge"] as const;
const settledAt = (provider: string) => ({
  status: "deposit_paid",
  provider,
  providerRef: "in_counter",
  amountCents: 1_500,
  manualHeldCents: 0,
  method: null,
});

describe.each(COUNTER)("a seat whose invoice was settled by %s at the counter", (provider) => {
  it("keeps the invoice's money apart from cash taken by hand", () => {
    expect(addsToHeldMoney(settledAt(provider))).toBe(true);
    expect(
      heldAfterDepositReceipt(settledAt(provider), {
        kind: "money",
        amountCents: 12_000,
        method: "cash",
      }),
    ).toEqual({
      amountCents: 13_500,
      manualHeldCents: 12_000,
      provider: "mixed",
      providerRef: "in_counter",
      method: "cash",
    });
  });

  it("refuses more money once part of it was given back", () => {
    expect(addsToHeldMoney({ ...settledAt(provider), status: "partly_refunded" })).toBe(false);
  });

  it("stays the invoice's own payment when no money is added", () => {
    expect(heldAfterDepositReceipt(settledAt(provider), { kind: "no_money" })).toEqual({
      amountCents: 1_500,
      manualHeldCents: 0,
      provider,
      providerRef: "in_counter",
      method: null,
    });
  });
});

it.each(["dive_package", "trip_credit"])(
  "never adds a hand mark to a seat paid by %s",
  (provider) => {
    expect(addsToHeldMoney(settledAt(provider))).toBe(false);
  },
);
