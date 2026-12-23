import { describe, expect, it } from "vitest";
import {
  discountOffCents,
  isPromoExhausted,
  isPromoRedeemable,
  isValidPromoDiscountAmountCents,
  isValidPromoDiscountPercent,
  normalizePromoCode,
  PROMO_CODE_MAX_LENGTH,
  promoDiscountColumns,
  promoDiscountOf,
  promoLedgerGroup,
  promoScopeCovers,
  promoWindowState,
} from "./promo-codes";

const NOON = new Date("2026-07-29T12:00:00.000Z");

type Redeemability = Parameters<typeof isPromoRedeemable>[0];

function promo(overrides: Partial<Redeemability> = {}): Redeemability {
  return {
    status: "active",
    scope: "all",
    startsAt: null,
    expiresAt: null,
    ...overrides,
  };
}

describe("normalizePromoCode", () => {
  it("upper-cases and drops whitespace, so a code copied out of an email still matches", () => {
    expect(normalizePromoCode(" reef 20 ")).toBe("REEF20");
    expect(normalizePromoCode("summer-2026")).toBe("SUMMER-2026");
  });

  it("rejects punctuation rather than stripping it into a different shop's real code", () => {
    for (const value of ["reef;20", "REEF*20", "drop--table'"]) {
      expect(normalizePromoCode(value)).toBeNull();
    }
  });

  it("rejects codes that are too short or too long to be real", () => {
    expect(normalizePromoCode("AB")).toBeNull();
    expect(normalizePromoCode("A".repeat(PROMO_CODE_MAX_LENGTH))).toHaveLength(
      PROMO_CODE_MAX_LENGTH,
    );
    expect(normalizePromoCode("A".repeat(PROMO_CODE_MAX_LENGTH + 1))).toBeNull();
  });

  it("keeps the exact edges: three characters is a code, forty is the longest", () => {
    // Literals, not the exported constants, so moving either bound fails here.
    expect(normalizePromoCode("ABC")).toBe("ABC");
    expect(normalizePromoCode("A".repeat(40))).toHaveLength(40);
    expect(normalizePromoCode("A".repeat(41))).toBeNull();
  });

  it("rejects non-strings and empty input", () => {
    for (const value of ["", "    ", null, undefined, 42, {}]) {
      expect(normalizePromoCode(value)).toBeNull();
    }
  });
});

describe("isValidPromoDiscountPercent", () => {
  it("accepts the whole 1–100 range the check constraint allows", () => {
    expect(isValidPromoDiscountPercent(1)).toBe(true);
    expect(isValidPromoDiscountPercent(100)).toBe(true);
  });

  it("refuses 0, over-100, fractional, and non-numeric discounts", () => {
    for (const value of [0, 101, -10, 12.5, "20", null]) {
      expect(isValidPromoDiscountPercent(value)).toBe(false);
    }
  });
});

describe("promoScopeCovers", () => {
  it("lets an all-scope code pay for either kind of booking", () => {
    expect(promoScopeCovers("all", "trip")).toBe(true);
    expect(promoScopeCovers("all", "course")).toBe(true);
  });

  it("keeps a trips-only code off a course, and a courses-only code off a trip", () => {
    expect(promoScopeCovers("trips", "trip")).toBe(true);
    expect(promoScopeCovers("trips", "course")).toBe(false);
    expect(promoScopeCovers("courses", "course")).toBe(true);
    expect(promoScopeCovers("courses", "trip")).toBe(false);
  });
});

describe("promoWindowState", () => {
  it("treats absent bounds as unbounded on that side", () => {
    expect(promoWindowState({ startsAt: null, expiresAt: null }, NOON)).toBe("live");
  });

  it("is not yet live before its start", () => {
    expect(
      promoWindowState({ startsAt: new Date("2026-08-01T00:00:00Z"), expiresAt: null }, NOON),
    ).toBe("not_started");
  });

  it("is live at its start instant and after it, and not a moment before", () => {
    const startsAt = new Date("2026-08-01T00:00:00Z");
    expect(promoWindowState({ startsAt, expiresAt: null }, startsAt)).toBe("live");
    expect(promoWindowState({ startsAt, expiresAt: null }, new Date(startsAt.getTime() + 1))).toBe(
      "live",
    );
    expect(promoWindowState({ startsAt, expiresAt: null }, new Date(startsAt.getTime() - 1))).toBe(
      "not_started",
    );
  });

  it("is dead at the expiry instant itself, not a moment after", () => {
    expect(promoWindowState({ startsAt: null, expiresAt: NOON }, NOON)).toBe("expired");
    expect(
      promoWindowState({ startsAt: null, expiresAt: new Date(NOON.getTime() + 1) }, NOON),
    ).toBe("live");
  });
});

describe("isPromoRedeemable", () => {
  it("accepts a live, active, in-scope code", () => {
    expect(isPromoRedeemable(promo(), "trip", NOON)).toBe(true);
  });

  it("refuses a code the shop switched off, or one that never minted at Stripe", () => {
    expect(isPromoRedeemable(promo({ status: "disabled" }), "trip", NOON)).toBe(false);
    expect(isPromoRedeemable(promo({ status: "failed" }), "trip", NOON)).toBe(false);
    expect(isPromoRedeemable(promo({ status: "pending" }), "trip", NOON)).toBe(false);
  });

  it("refuses an out-of-window or out-of-scope code", () => {
    expect(isPromoRedeemable(promo({ expiresAt: NOON }), "trip", NOON)).toBe(false);
    expect(
      isPromoRedeemable(promo({ startsAt: new Date("2026-08-01T00:00:00Z") }), "trip", NOON),
    ).toBe(false);
    expect(isPromoRedeemable(promo({ scope: "courses" }), "trip", NOON)).toBe(false);
  });
});

describe("discountOffCents", () => {
  const percent = (value: number) => ({ kind: "percent", percent: value }) as const;
  const amount = (cents: number) => ({ kind: "amount", amountCents: cents }) as const;

  it("takes a percent off, rounding the discount up so the shop's share is a floor", () => {
    expect(discountOffCents(13000, percent(20))).toBe(2600);
    // 12345 * 15% = 1851.75 → the discount rounds up to 1852.
    expect(discountOffCents(12345, percent(15))).toBe(1852);
  });

  it("handles the ends of the percent range without going over the total", () => {
    expect(discountOffCents(13000, percent(100))).toBe(13000);
    expect(discountOffCents(0, percent(50))).toBe(0);
  });

  it("takes nothing off for an amount or total that is not a usable number of cents", () => {
    expect(discountOffCents(Number.NaN, percent(10))).toBe(0);
    expect(discountOffCents(Number.NaN, amount(500))).toBe(0);
    expect(discountOffCents(-500, amount(100))).toBe(0);
    expect(discountOffCents(1000, amount(Number.NaN))).toBe(0);
    expect(discountOffCents(1000, amount(-300))).toBe(0);
    expect(discountOffCents(1000, percent(Number.POSITIVE_INFINITY))).toBe(0);
  });

  it("takes a fixed amount off exactly", () => {
    expect(discountOffCents(13000, amount(2000))).toBe(2000);
  });

  it("never takes a line below zero: $50 off a $30 booking leaves nothing to pay", () => {
    expect(discountOffCents(3000, amount(5000))).toBe(3000);
    expect(discountOffCents(0, amount(2000))).toBe(0);
  });
});

describe("a fixed amount is per booking, not per diver", () => {
  it("comes off a party's whole checkout once: four divers at $120 with $20 off pay $460", () => {
    // The checkout is one Stripe session for the whole party; the amount is
    // taken from its discountable total, not multiplied by the party size.
    const party = 4 * 12000;
    expect(discountOffCents(party, { kind: "amount", amountCents: 2000 })).toBe(2000);
  });
});

describe("promoDiscountOf", () => {
  it("reads whichever column is set", () => {
    expect(promoDiscountOf({ discountPercent: 10, discountAmountCents: null })).toEqual({
      kind: "percent",
      percent: 10,
    });
    expect(promoDiscountOf({ discountPercent: null, discountAmountCents: 2500 })).toEqual({
      kind: "amount",
      amountCents: 2500,
    });
  });

  it("treats a zero column as no discount, and lets the other column speak", () => {
    expect(promoDiscountOf({ discountPercent: null, discountAmountCents: 0 })).toBeNull();
    expect(promoDiscountOf({ discountPercent: 0, discountAmountCents: null })).toBeNull();
    expect(promoDiscountOf({ discountPercent: 15, discountAmountCents: 0 })).toEqual({
      kind: "percent",
      percent: 15,
    });
    expect(promoDiscountOf({ discountPercent: 0, discountAmountCents: 700 })).toEqual({
      kind: "amount",
      amountCents: 700,
    });
    expect(promoDiscountOf({ discountPercent: 1, discountAmountCents: null })).toEqual({
      kind: "percent",
      percent: 1,
    });
    expect(promoDiscountOf({ discountPercent: null, discountAmountCents: 1 })).toEqual({
      kind: "amount",
      amountCents: 1,
    });
  });

  it("answers null for a row that holds neither, rather than guessing", () => {
    expect(promoDiscountOf({ discountPercent: null, discountAmountCents: null })).toBeNull();
  });

  it("round-trips through the two columns, the other one always null", () => {
    expect(promoDiscountColumns({ kind: "amount", amountCents: 900 })).toEqual({
      discountPercent: null,
      discountAmountCents: 900,
    });
    expect(promoDiscountColumns({ kind: "percent", percent: 15 })).toEqual({
      discountPercent: 15,
      discountAmountCents: null,
    });
  });
});

describe("isValidPromoDiscountAmountCents", () => {
  it("takes a positive whole number of minor units and nothing else", () => {
    expect(isValidPromoDiscountAmountCents(2000)).toBe(true);
    expect(isValidPromoDiscountAmountCents(1)).toBe(true);
    expect(isValidPromoDiscountAmountCents(0)).toBe(false);
    expect(isValidPromoDiscountAmountCents(-100)).toBe(false);
    expect(isValidPromoDiscountAmountCents(12.5)).toBe(false);
    expect(isValidPromoDiscountAmountCents("2000")).toBe(false);
  });
});

/**
 * Slice 9g of ADR 20260827-the-shops-shelves: the staff codes list is one
 * ledger grouped live / scheduled / ended.
 *
 * The rule worth pinning is which facts decide the shelf. The window and the
 * cap do; `status` does not — a shared fact belongs to the group header, an
 * exceptional one to the row's badge, and a grouping that swallowed `disabled`
 * or `failed` would put a code on a shelf that describes neither its window
 * nor its trouble. It is exactly the kind of rule a later "tidy-up" undoes
 * because the result looks neater.
 */
describe("promoLedgerGroup", () => {
  const shelf = (overrides: Partial<Parameters<typeof promoLedgerGroup>[0]> = {}) =>
    promoLedgerGroup(
      { startsAt: null, expiresAt: null, timesRedeemed: 0, maxRedemptions: null, ...overrides },
      NOON,
    );

  it("files an open, uncapped window as live", () => {
    expect(shelf()).toBe("live");
    expect(shelf({ expiresAt: new Date("2026-08-01T00:00:00Z") })).toBe("live");
  });

  it("files a window that has not opened as scheduled", () => {
    expect(shelf({ startsAt: new Date("2026-08-01T00:00:00Z") })).toBe("scheduled");
  });

  it("files an expired window as ended, on the instant it expires", () => {
    expect(shelf({ expiresAt: NOON })).toBe("ended");
  });

  it("files a code spent to its cap as ended, even with the window wide open", () => {
    expect(shelf({ timesRedeemed: 20, maxRedemptions: 20 })).toBe("ended");
    expect(shelf({ timesRedeemed: 19, maxRedemptions: 20 })).toBe("live");
  });

  it("never lets status choose the shelf — that is the row's badge, not the group", () => {
    // A switched-off code with a live window is on the Live shelf saying
    // "Switched off": the window is the shared fact, the switch is this one
    // row's exception. The type does not even accept a status, which is the
    // enforcement; this asserts the reading the type protects.
    const off = { startsAt: null, expiresAt: null, timesRedeemed: 3, maxRedemptions: null };
    expect(promoLedgerGroup(off, NOON)).toBe("live");
  });
});

describe("isPromoExhausted", () => {
  it("is never true for an uncapped code, however many times it has been used", () => {
    expect(isPromoExhausted({ timesRedeemed: 900, maxRedemptions: null })).toBe(false);
  });

  it("counts the cap as reached, not merely passed", () => {
    expect(isPromoExhausted({ timesRedeemed: 5, maxRedemptions: 5 })).toBe(true);
    expect(isPromoExhausted({ timesRedeemed: 4, maxRedemptions: 5 })).toBe(false);
  });
});
