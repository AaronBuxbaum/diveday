import { describe, expect, it, vi } from "vitest";
import { customerProviderFromEnvironment } from "@/db/money/stripe-providers";
import { stripeResponse } from "@/test/substrate-fixtures/lib/payments/__fixtures__/stripe-response";
import { ERASURE_FAILURE_DETAIL } from "./erasure-failure";

function providerWith(env: Record<string, string | undefined>, fetchImpl: unknown) {
  return customerProviderFromEnvironment(env, fetchImpl as typeof fetch);
}

const CONFIGURED = { STRIPE_SECRET_KEY: "sk_test_123" };

describe("stripe customer provider", () => {
  it("is not_configured without a Stripe key", async () => {
    const fetchImpl = vi.fn();
    const provider = providerWith({}, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_1", "key")).toEqual({
      status: "not_configured",
    });
    // And it never reaches out — a deployment with no key must not be making
    // half-authenticated calls at Stripe.
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("deletes on the connected account, with the idempotency key", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(stripeResponse({ id: "cus_1", deleted: true }, 200));
    const provider = providerWith(CONFIGURED, fetchImpl);

    expect(
      await provider.deleteCustomer("acct_1", "cus_1", "obligation-1:customer-delete"),
    ).toEqual({ status: "deleted" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.stripe.com/v1/customers/cus_1",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({
          Authorization: "Bearer sk_test_123",
          // The delete must land in the *shop's* account, never the platform's.
          "Stripe-Account": "acct_1",
          "Idempotency-Key": "obligation-1:customer-delete",
        }),
      }),
    );
  });

  it("treats a 404 as already deleted rather than a failure to retry forever", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(stripeResponse({}, 404));
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_gone", "key")).toEqual({
      status: "already_deleted",
    });
  });

  it("reports a Stripe error with its code, bounded in length", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        stripeResponse({ error: { code: "account_invalid", message: "x".repeat(500) } }, 401),
      );
    const provider = providerWith(CONFIGURED, fetchImpl);
    const result = await provider.deleteCustomer("acct_1", "cus_1", "key");
    expect(result).toEqual({ status: "failed", error: "HTTP 401: account_invalid" });
  });

  // Issue #2334: Stripe's free-text `message` can quote the object or input it
  // refused, and this result lands in the erasure ledger. Only the status and
  // Stripe's own code or type vocabulary may reach it.
  it("records the error type, never the message, when Stripe sends no code", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      stripeResponse(
        {
          error: {
            type: "invalid_request_error",
            message: "No such customer: 'cus_1' (nora@example.com)",
          },
        },
        400,
      ),
    );
    const provider = providerWith(CONFIGURED, fetchImpl);
    const result = await provider.deleteCustomer("acct_1", "cus_1", "key");
    expect(result).toEqual({ status: "failed", error: "HTTP 400: invalid_request_error" });
    expect(JSON.stringify(result)).not.toContain("nora@example.com");
  });

  it("records only the status when Stripe sends a message and nothing else", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        stripeResponse({ error: { message: "Invalid email: nora@example.com" } }, 400),
      );
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_1", "key")).toEqual({
      status: "failed",
      error: "HTTP 400",
    });
  });

  it("drops a code that is not a plain token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(stripeResponse({ error: { code: "bad email nora@example.com" } }, 400));
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_1", "key")).toEqual({
      status: "failed",
      error: "HTTP 400",
    });
  });

  it("survives a non-JSON error body", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("<html>not json</html>", { status: 502 }));
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_1", "key")).toEqual({
      status: "failed",
      error: "HTTP 502",
    });
  });

  it("takes any non-empty id in the deleted envelope, one character included", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(stripeResponse({ id: "c", deleted: true }, 200));
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "c", "key")).toEqual({ status: "deleted" });
  });

  it("refuses to call it deleted when Stripe says it is not", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(stripeResponse({ id: "cus_1", deleted: false }, 200));
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_1", "key")).toMatchObject({
      status: "failed",
    });
  });

  // The result of this call is written into a compliance ledger as "Stripe
  // erased this customer". A 200 that does not actually say `deleted: true` is
  // not that evidence, and treating it as such discharges the obligation and
  // files a false attestation — the one failure mode worth being paranoid
  // about here. Failing instead only costs a retry.
  it.each([
    ["the deleted flag is missing entirely", { id: "cus_1" }],
    ["the body is a live customer object", { id: "cus_1", object: "customer", email: null }],
    ["the body is not the deleted envelope at all", { ok: true }],
  ])("refuses to call it deleted when %s", async (_name, body) => {
    const fetchImpl = vi.fn().mockResolvedValue(stripeResponse(body, 200));
    const provider = providerWith(CONFIGURED, fetchImpl);
    expect(await provider.deleteCustomer("acct_1", "cus_1", "key")).toMatchObject({
      status: "failed",
    });
  });

  it("turns a network throw into a fixed failure, never the thrown text or an exception", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValue(new TypeError("fetch failed: email=nora@example.com"));
    const provider = providerWith(CONFIGURED, fetchImpl);
    const result = await provider.deleteCustomer("acct_1", "cus_1", "key");
    expect(result).toEqual({ status: "failed", error: ERASURE_FAILURE_DETAIL.unanswered });
    expect(JSON.stringify(result)).not.toContain("nora@example.com");
  });
});
