import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDER_REGISTRY } from "./registry";

describe("integration provider registry", () => {
  it("keeps every provider in one public register", () => {
    expect(Object.keys(INTEGRATION_PROVIDER_REGISTRY)).toEqual([
      "shopify",
      "quickbooks",
      "square",
      "zapier",
    ]);
  });

  it("declares event ownership separately from connection type", () => {
    expect(INTEGRATION_PROVIDER_REGISTRY.shopify.eventTypes).toEqual([]);
    expect(INTEGRATION_PROVIDER_REGISTRY.quickbooks.eventTypes).toEqual([
      "order.paid",
      "order.refunded",
      "order.voided",
    ]);
    expect(INTEGRATION_PROVIDER_REGISTRY.zapier.eventTypes).toContain("order.created");
  });
});
