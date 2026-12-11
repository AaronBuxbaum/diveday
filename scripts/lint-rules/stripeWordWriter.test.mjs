import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/s/[shopSlug]/checkout/return/page.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "stripeWordWriter");

describe("stripeWordWriter", () => {
  it.each([
    ["the checkout writer", 'import { markCheckoutPaidBySessionId } from "@/db/money/checkouts";'],
    [
      "the writer beside a read",
      'import {\n  getCheckout,\n  markCheckoutPaidBySessionId as paid,\n} from "@/db/money/checkouts/settle";',
    ],
    ["the invoice writer", 'import { applyInvoicePaid } from "@/db/money/orders";'],
    ["a re-export", 'export { applyInvoicePaid } from "@/db/money/orders";'],
    [
      "a namespace read",
      'import * as checkouts from "@/db/money/checkouts";\nawait checkouts.markCheckoutPaidBySessionId(db, id);',
    ],
    [
      "a dynamic import",
      'const orders = await import("@/db/money/orders");\nawait orders.applyInvoicePaid(db, input);',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names the authenticated read in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'import { applyInvoicePaid } from "@/db/money/orders";\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "stripeWordWriter");
    expect(refusal?.message).toMatch(/refreshCheckoutFromStripe/);
  });

  it("leaves the authenticated reads alone", () => {
    expect(
      lint('import { refreshCheckoutFromStripe, refreshOrderStatus } from "@/db/money/checkouts";'),
    ).toEqual([]);
  });

  it.each([
    "src/features/money/payments/stripe-events.ts",
    "src/features/money/checkout-recovery/store.ts",
    "src/db/money/checkouts/index.ts",
    "src/db/money/orders.test-support.ts",
    "src/test/shop-facts/collection-billing.ts",
    "src/features/money/payments/stripe-events.test.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint('import { markCheckoutPaidBySessionId } from "@/db/money/checkouts";', file),
    ).toEqual([]);
  });

  it("refuses one beside the webhook", () => {
    const file = "src/features/money/payments/stripe-webhook-handlers.ts";
    expect(lint('import { applyInvoicePaid } from "@/db/money/orders";', file)).toEqual([
      `${file}:1`,
    ]);
  });
});
