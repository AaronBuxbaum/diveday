import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/platform/webhook-refusal", () => ({ logWebhookRefusal: vi.fn() }));

const { logWebhookRefusal } = await import("@/features/platform/webhook-refusal");
const { WebhookRefusal, webhookHandshakeRoute, webhookRoute } = await import("./webhook-route");

const run = vi.fn(async (event: string) => new Response(event, { status: 200 }));
const verify = vi.fn(({ payload, headers }: { payload: string; headers: Headers }) =>
  headers.get("x-signature") === "good" ? payload : new WebhookRefusal("invalid_signature"),
);
const POST = webhookRoute({ webhook: "stripe", maxBytes: 32, verify, run });

function delivery(payload: string, signature?: string) {
  return new Request("http://localhost/api/webhooks/x", {
    method: "POST",
    body: payload,
    headers: signature ? { "x-signature": signature } : {},
  });
}

beforeEach(() => {
  run.mockClear();
  verify.mockClear();
  vi.mocked(logWebhookRefusal).mockClear();
});

describe("webhookRoute", () => {
  it.each([undefined, "bad"])(
    "refuses signature %s with a bodiless 400, logged, and runs nothing",
    async (signature) => {
      const response = await POST(delivery("{}", signature));
      expect(response.status).toBe(400);
      expect(await response.text()).toBe("");
      expect(logWebhookRefusal).toHaveBeenCalledExactlyOnceWith("stripe", "invalid_signature");
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("answers 503 when no secret is configured, so the provider retries", async () => {
    verify.mockReturnValueOnce(new WebhookRefusal("not_configured"));
    expect((await POST(delivery("{}", "good"))).status).toBe(503);
    expect(logWebhookRefusal).toHaveBeenCalledExactlyOnceWith("stripe", "not_configured");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an oversized body before its signature is checked", async () => {
    expect((await POST(delivery("x".repeat(33), "good"))).status).toBe(400);
    expect(logWebhookRefusal).toHaveBeenCalledExactlyOnceWith("stripe", "unreadable_body");
    expect(verify).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("verifies the exact bytes sent and hands run only what was verified", async () => {
    const payload = '{ "a":1,  "b":"é" }';
    const response = await POST(delivery(payload, "good"));
    expect(response.status).toBe(200);
    expect(verify.mock.calls[0]?.[0].payload).toBe(payload);
    expect(run).toHaveBeenCalledExactlyOnceWith(payload);
    expect(logWebhookRefusal).not.toHaveBeenCalled();
  });
});

describe("webhookHandshakeRoute", () => {
  const GET = webhookHandshakeRoute({
    challenge: (params) => (params.get("token") === "good" ? params.get("challenge") : null),
  });
  const ask = (query: string) => GET(new Request(`http://localhost/api/webhooks/x?${query}`));

  it("echoes a verified challenge as plain text", async () => {
    const response = await ask("token=good&challenge=%3Cb%3E42");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(await response.text()).toBe("<b>42");
  });

  it.each(["token=bad&challenge=42", "token=good", ""])(
    "answers %s with a bodiless 403",
    async (query) => {
      const response = await ask(query);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("");
    },
  );
});
