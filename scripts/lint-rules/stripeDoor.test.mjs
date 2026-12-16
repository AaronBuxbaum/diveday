import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/lib/money/payments/refunds.ts";
const CLIENT = "src/lib/money/payments/stripe-client.ts";
const WEBHOOK = "src/features/money/payments/webhook.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "stripeDoor");
const SDK = 'import Stripe from "stripe";';

describe("stripeDoor", () => {
  it.each([
    ["the SDK loaded by a third file", SDK],
    ["the SDK loaded at run time", 'export const load = () => import("stripe");'],
    [
      "a hand fetch of the API host",
      'export const r = () => fetch("https://api.stripe.com/v1/refunds");',
    ],
    [
      "a hand fetch of the Connect host through a wrapper",
      "export const r = (id) => timedFetch(`https://connect.stripe.com/oauth/${id}`);",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it("refuses a client built in the webhook", () => {
    expect(lint(`${SDK}\nexport const c = new Stripe("sk_test");`, WEBHOOK)).toHaveLength(1);
  });

  it.each([
    ["the client loading the SDK", `${SDK}\nexport const c = new Stripe("sk_test");`, CLIENT],
    [
      "the client fetching a host",
      'export const r = () => fetch("https://api.stripe.com/v1");',
      CLIENT,
    ],
    [
      "the webhook loading the SDK to check a signature",
      `${SDK}\nexport const check = Stripe.webhooks;`,
      WEBHOOK,
    ],
    [
      "a dashboard link with no fetch",
      'export const DASHBOARD = "https://connect.stripe.com/express";',
      FILE,
    ],
    ["a package whose name only starts with stripe", 'import { x } from "stripe-mock";', FILE],
    ["a test", SDK, "src/lib/money/payments/refunds.test.ts"],
  ])("leaves %s alone", (_name, body, file) => {
    expect(lint(body, file)).toEqual([]);
  });
});
