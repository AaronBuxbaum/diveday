import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./rules", () => ({
  SNS_MAX_BODY_BYTES: 64,
  verifySnsMessage: vi.fn(),
  confirmSnsSubscription: vi.fn(),
}));

const { verifySnsMessage, confirmSnsSubscription } = await import("./rules");
const { snsWebhookRoute } = await import("./gate");

const request = (body = "payload") =>
  new Request("http://localhost/webhook", { method: "POST", body });
const run = vi.fn(async () => new Response(null, { status: 202 }));
const notification = {
  Type: "Notification" as const,
  MessageId: "m1",
  TopicArn: "topic",
  Message: "{}",
  Timestamp: "2026-10-30T12:00:00.000Z",
  SignatureVersion: "1",
  Signature: "sig",
  SigningCertURL: "https://sns.us-east-1.amazonaws.com/cert.pem",
};

const TOPIC_ENV = {
  ses: "SES_SNS_TOPIC_ARN",
  sms: "SMS_SNS_TOPIC_ARN",
  email_inbound: "EMAIL_INBOUND_SNS_TOPIC_ARN",
} as const;
const deliver = (webhook: keyof typeof TOPIC_ENV, body?: string) =>
  snsWebhookRoute({ webhook, topicArn: TOPIC_ENV[webhook], run })(request(body));

afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  run.mockClear();
  vi.stubEnv("SES_SNS_TOPIC_ARN", "ses-topic");
  vi.stubEnv("SMS_SNS_TOPIC_ARN", "sms-topic");
  vi.stubEnv("EMAIL_INBOUND_SNS_TOPIC_ARN", "email_inbound-topic");
  vi.mocked(verifySnsMessage).mockReset();
  vi.mocked(confirmSnsSubscription).mockReset();
});

describe("snsWebhookRoute", () => {
  it("rejects an oversized body before verification", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await deliver("ses", "x".repeat(65))).status).toBe(400);
    expect(verifySnsMessage).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    ["not_configured", 503],
    ["certificate_unavailable", 503],
    ["malformed", 400],
    ["invalid_signature", 400],
    ["invalid_topic", 400],
    ["stale", 400],
  ] as const)("maps %s to HTTP %i and records the route refusal", async (status, httpStatus) => {
    vi.mocked(verifySnsMessage).mockResolvedValueOnce({ status });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await deliver("sms")).status).toBe(httpStatus);
    expect(verifySnsMessage).toHaveBeenCalledWith("payload", "sms-topic");
    expect(run).not.toHaveBeenCalled();
    expect(status === "not_configured" ? error : warn).toHaveBeenCalled();
    expect(confirmSnsSubscription).not.toHaveBeenCalled();
    error.mockRestore();
    warn.mockRestore();
  });

  it.each(["ses", "sms", "email_inbound"] as const)(
    "passes a verified notification through for %s",
    async (webhook) => {
      vi.mocked(verifySnsMessage).mockResolvedValueOnce({
        status: "verified",
        message: notification,
      });
      expect((await deliver(webhook)).status).toBe(202);
      expect(run).toHaveBeenCalledWith(notification);
      expect(verifySnsMessage).toHaveBeenCalledWith("payload", `${webhook}-topic`);
      expect(confirmSnsSubscription).not.toHaveBeenCalled();
    },
  );

  it.each(["SubscriptionConfirmation", "UnsubscribeConfirmation"] as const)(
    "confirms verified %s messages and acknowledges even when confirmation fails",
    async (type) => {
      vi.mocked(verifySnsMessage).mockResolvedValueOnce({
        status: "verified",
        message: {
          ...notification,
          Type: type,
          SubscribeURL: "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription",
        },
      });
      vi.mocked(confirmSnsSubscription).mockResolvedValueOnce(false);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await deliver("email_inbound")).status).toBe(200);
      expect(run).not.toHaveBeenCalled();
      expect(confirmSnsSubscription).toHaveBeenCalledWith(
        "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription",
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"email_inbound.subscription_confirmation"'),
      );
      warn.mockRestore();
    },
  );

  it.each([
    ["ses", "ses_webhook.subscription_confirmation"],
    ["sms", "sms_webhook.subscription_confirmation"],
    ["email_inbound", "email_inbound.subscription_confirmation"],
  ] as const)("keeps the %s confirmation event name", async (webhook, event) => {
    vi.mocked(verifySnsMessage).mockResolvedValueOnce({
      status: "verified",
      message: {
        ...notification,
        Type: "SubscriptionConfirmation",
        SubscribeURL: "https://sns.us-east-1.amazonaws.com/",
      },
    });
    vi.mocked(confirmSnsSubscription).mockResolvedValueOnce(true);
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    await deliver(webhook);
    expect(info).toHaveBeenCalledWith(expect.stringContaining(`"${event}"`));
    info.mockRestore();
  });

  it("logs an absent confirmation URL as unconfirmed while acknowledging it", async () => {
    vi.mocked(verifySnsMessage).mockResolvedValueOnce({
      status: "verified",
      message: { ...notification, Type: "SubscriptionConfirmation" },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await deliver("ses")).status).toBe(200);
    expect(run).not.toHaveBeenCalled();
    expect(confirmSnsSubscription).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"ses_webhook.subscription_confirmation"'),
    );
    warn.mockRestore();
  });
});
