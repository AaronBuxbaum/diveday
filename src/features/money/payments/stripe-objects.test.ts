import { describe, expect, it } from "vitest";
import {
  checkoutSessionObjectSchema,
  idOf,
  inShopUnits,
  invoiceObjectSchema,
} from "./stripe-objects";

describe("invoiceObjectSchema", () => {
  it("takes a one-character invoice id, the floor", () => {
    expect(invoiceObjectSchema.safeParse({ id: "i" }).success).toBe(true);
    expect(invoiceObjectSchema.safeParse({ id: "" }).success).toBe(false);
  });
});

describe("checkoutSessionObjectSchema", () => {
  it("takes a one-character session id, the floor", () => {
    expect(checkoutSessionObjectSchema.safeParse({ id: "s" }).success).toBe(true);
    expect(checkoutSessionObjectSchema.safeParse({ id: "" }).success).toBe(false);
  });

  it.each([
    ["customer", "c"],
    ["customer", { id: "c" }],
    ["payment_intent", "p"],
    ["payment_intent", { id: "p" }],
  ])("takes a one-character %s reference, string or expanded", (field, ref) => {
    const parsed = checkoutSessionObjectSchema.safeParse({ id: "cs_1", [field]: ref });
    expect(parsed.success).toBe(true);
    expect(idOf(parsed.data?.[field as "customer" | "payment_intent"])).toBe(
      typeof ref === "string" ? ref : ref.id,
    );
  });

  it.each([
    ["customer", ""],
    ["customer", { id: "" }],
    ["payment_intent", ""],
    ["payment_intent", { id: "" }],
  ])("refuses an empty %s reference", (field, ref) => {
    expect(checkoutSessionObjectSchema.safeParse({ id: "cs_1", [field]: ref }).success).toBe(false);
  });
});

describe.each([
  ["invoiceObjectSchema", invoiceObjectSchema],
  ["checkoutSessionObjectSchema", checkoutSessionObjectSchema],
])("%s currency", (_, schema) => {
  it("takes a three-letter currency and nothing shorter or longer", () => {
    expect(schema.safeParse({ id: "x", currency: "usd" }).success).toBe(true);
    expect(schema.safeParse({ id: "x", currency: "us" }).success).toBe(false);
    expect(schema.safeParse({ id: "x", currency: "usdx" }).success).toBe(false);
  });
});

describe("inShopUnits", () => {
  it("converts a Stripe figure to the shop's unit where the two disagree", () => {
    // Stripe counts IDR in hundredths; DiveDay counts whole rupiah.
    expect(inShopUnits(150_000_000, "idr")).toBe(1_500_000);
    expect(inShopUnits(0, "idr")).toBe(0);
  });

  it("keeps a figure as given where the two agree", () => {
    expect(inShopUnits(4_250, "usd")).toBe(4_250);
  });

  it("keeps absent absent and null null, whatever the currency", () => {
    expect(inShopUnits(undefined, "idr")).toBeUndefined();
    expect(inShopUnits(null, "idr")).toBeNull();
  });

  it("keeps a figure as given when Stripe named no currency", () => {
    expect(inShopUnits(150_000_000, null)).toBe(150_000_000);
    expect(inShopUnits(150_000_000, undefined)).toBe(150_000_000);
    expect(inShopUnits(150_000_000, "")).toBe(150_000_000);
  });
});

describe("idOf", () => {
  it("reads a string reference as itself and an expanded one by its id", () => {
    expect(idOf("pi_1")).toBe("pi_1");
    expect(idOf({ id: "pi_2" })).toBe("pi_2");
  });

  it("reads no reference as null", () => {
    expect(idOf(null)).toBeNull();
    expect(idOf(undefined)).toBeNull();
    expect(idOf("")).toBeNull();
  });
});
