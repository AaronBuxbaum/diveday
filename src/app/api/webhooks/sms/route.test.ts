import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import "@/test/harness";
import { SENTINEL_DB as FAKE_DB } from "@/test/sentinel-db";

vi.mock("@/db/messages/notification-deliveries", () => ({ applyProviderEmailEvent: vi.fn() }));
vi.mock("@/db/messages/sms-opt-outs", () => ({ recordSmsKeyword: vi.fn() }));
vi.mock("@/features/boarding/running-late", () => ({ markPhoneRunningLate: vi.fn() }));
vi.mock("@/features/messages/sms-sender", () => ({ shopForSmsSender: vi.fn() }));
vi.mock("@/features/messages/sms-webhook/cancel-by-text", () => ({
  noteCancelByText: vi.fn(async () => ({ seats: 1 })),
}));
vi.mock("@/features/messages/sms-webhook/keyword-reply", () => ({
  handleSmsKeyword: vi.fn(async () => "awaiting_confirmation"),
}));
vi.mock("@/features/messages/sms-webhook/late-answer", () => ({
  answerLateByText: vi.fn(async () => "answered"),
}));
vi.mock("@/features/messages/sns-webhook/rules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/messages/sns-webhook/rules")>();
  return { ...actual, verifySnsMessage: vi.fn(), confirmSnsSubscription: vi.fn() };
});

import { applyProviderEmailEvent } from "@/db/messages/notification-deliveries";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import { markPhoneRunningLate } from "@/features/boarding/running-late";
import { shopForSmsSender } from "@/features/messages/sms-sender";
import { noteCancelByText } from "@/features/messages/sms-webhook/cancel-by-text";
import { handleSmsKeyword } from "@/features/messages/sms-webhook/keyword-reply";
import { answerLateByText } from "@/features/messages/sms-webhook/late-answer";
import { verifySnsMessage } from "@/features/messages/sns-webhook/rules";
import { POST } from "./route";

function webhookRequest() {
  return new Request("http://localhost/api/webhooks/sms", { method: "POST", body: "{}" });
}

function verified(body: unknown) {
  vi.mocked(verifySnsMessage).mockResolvedValue({
    status: "verified",
    message: {
      Type: "Notification",
      MessageId: "m1",
      TopicArn: "arn:aws:sns:us-east-1:123456789012:diveday-sms-delivery-receipts",
      Message: JSON.stringify(body),
      Timestamp: "2026-10-07T00:00:00.000Z",
      SignatureVersion: "1",
      Signature: "sig",
      SigningCertURL: "https://sns.us-east-1.amazonaws.com/cert.pem",
    },
  });
}

const inbound = (messageBody: string) => ({
  originationNumber: "+13055550134",
  destinationNumber: "+18335550100",
  messageKeyword: "KEYWORD_123456789012",
  messageBody,
  inboundMessageId: "cae173d2-66b9-564c-8309-21f858e9fb84",
});

beforeEach(() => {
  vi.stubEnv(
    "SMS_SNS_TOPIC_ARN",
    "arn:aws:sns:us-east-1:123456789012:diveday-sms-delivery-receipts",
  );
  vi.mocked(getDb).mockResolvedValue(FAKE_DB);
  vi.mocked(applyProviderEmailEvent).mockReset().mockResolvedValue("applied");
  vi.mocked(recordSmsKeyword).mockReset();
  vi.mocked(markPhoneRunningLate).mockReset().mockResolvedValue({ status: "closed" });
  vi.mocked(shopForSmsSender).mockReset().mockResolvedValue(null);
  vi.mocked(verifySnsMessage).mockReset();
});

describe("sms webhook route — replies to the texting number", () => {
  it("puts a number that replied STOP on the stop list", async () => {
    verified(inbound("Stop"));
    const response = await POST(webhookRequest());
    expect(response.status).toBe(200);
    expect(verifySnsMessage).toHaveBeenCalledWith(
      "{}",
      "arn:aws:sns:us-east-1:123456789012:diveday-sms-delivery-receipts",
    );
    expect(recordSmsKeyword).toHaveBeenCalledWith(FAKE_DB, {
      phone: "+13055550134",
      optedOut: true,
      // The time SNS signed, so a retried delivery keeps its place in line.
      keywordAt: new Date("2026-10-07T00:00:00.000Z"),
    });
    expect(applyProviderEmailEvent).not.toHaveBeenCalled();
  });

  it("stops texts on CANCEL and still tells the shop about the seat (notifications-09)", async () => {
    vi.mocked(noteCancelByText).mockClear();
    verified(inbound("CANCEL"));
    await POST(webhookRequest());
    expect(recordSmsKeyword).toHaveBeenCalledWith(
      FAKE_DB,
      expect.objectContaining({ phone: "+13055550134", optedOut: true }),
    );
    expect(noteCancelByText).toHaveBeenCalledWith(
      FAKE_DB,
      expect.objectContaining({ phone: "+13055550134", word: "CANCEL" }),
    );
  });

  it("keeps texting a CANCELAR and tells the shop", async () => {
    vi.mocked(noteCancelByText).mockClear();
    verified(inbound("CANCELAR"));
    await POST(webhookRequest());
    expect(recordSmsKeyword).not.toHaveBeenCalled();
    expect(noteCancelByText).toHaveBeenCalledWith(
      FAKE_DB,
      expect.objectContaining({ word: "CANCELAR" }),
    );
  });

  it("takes a number off the stop list when it replies START", async () => {
    verified(inbound("START"));
    const response = await POST(webhookRequest());
    expect(response.status).toBe(200);
    expect(recordSmsKeyword).toHaveBeenCalledWith(FAKE_DB, {
      phone: "+13055550134",
      optedOut: false,
      keywordAt: new Date("2026-10-07T00:00:00.000Z"),
    });
  });

  it("marks the number's next departure when it replies LATE, at the signed time (J3)", async () => {
    verified(inbound("Late"));
    const response = await POST(webhookRequest());
    expect(response.status).toBe(200);
    expect(markPhoneRunningLate).toHaveBeenCalledWith(FAKE_DB, {
      phone: "+13055550134",
      now: new Date("2026-10-07T00:00:00.000Z"),
      // The shared sender names no shop.
      shopId: null,
    });
    expect(shopForSmsSender).toHaveBeenCalledWith(FAKE_DB, "+18335550100");
    // The diver hears back, from the outcome the write returned.
    vi.mocked(markPhoneRunningLate).mockResolvedValueOnce({ status: "closed" });
    verified(inbound("Late"));
    await POST(webhookRequest());
    expect(answerLateByText).toHaveBeenLastCalledWith(FAKE_DB, {
      phone: "+13055550134",
      outcome: { status: "closed" },
    });
    // Never the stop list, and never a delivery receipt.
    expect(recordSmsKeyword).not.toHaveBeenCalled();
    expect(applyProviderEmailEvent).not.toHaveBeenCalled();
  });

  it("hands a C to the reply-keyword path with the texted number's shop and the signed time", async () => {
    vi.mocked(handleSmsKeyword).mockClear();
    vi.mocked(shopForSmsSender).mockResolvedValue("shop-b");
    verified(inbound("C"));
    const response = await POST(webhookRequest());
    expect(response.status).toBe(200);
    expect(handleSmsKeyword).toHaveBeenCalledWith(FAKE_DB, {
      phone: "+13055550134",
      body: "C",
      receivedAt: new Date("2026-10-07T00:00:00.000Z"),
      providerMessageId: "m1",
      senderShopId: "shop-b",
    });
    expect(recordSmsKeyword).not.toHaveBeenCalled();
    expect(applyProviderEmailEvent).not.toHaveBeenCalled();
  });

  it("hands the shop that owns the texted number to the LATE write (issue 2320)", async () => {
    vi.mocked(shopForSmsSender).mockResolvedValue("shop-b");
    verified(inbound("Late"));
    await POST(webhookRequest());
    expect(markPhoneRunningLate).toHaveBeenCalledWith(FAKE_DB, {
      phone: "+13055550134",
      now: new Date("2026-10-07T00:00:00.000Z"),
      shopId: "shop-b",
    });
  });

  it("acknowledges HELP and any other reply without changing anything", async () => {
    for (const body of ["HELP", "See you at the dock"]) {
      verified(inbound(body));
      const response = await POST(webhookRequest());
      expect(response.status).toBe(200);
    }
    expect(recordSmsKeyword).not.toHaveBeenCalled();
    expect(markPhoneRunningLate).not.toHaveBeenCalled();
    expect(applyProviderEmailEvent).not.toHaveBeenCalled();
  });

  it("refuses an unverified STOP before touching the stop list", async () => {
    vi.mocked(verifySnsMessage).mockResolvedValue({ status: "invalid_signature" });
    const response = await POST(webhookRequest());
    expect(response.status).toBe(400);
    expect(recordSmsKeyword).not.toHaveBeenCalled();
  });

  it("still applies a delivery receipt arriving on the same topic", async () => {
    verified({
      notification: { messageId: "sns-1", timestamp: "2026-10-07 00:00:00.000" },
      delivery: { providerResponse: "Unknown error" },
      status: "FAILURE",
    });
    const response = await POST(webhookRequest());
    expect(response.status).toBe(200);
    expect(applyProviderEmailEvent).toHaveBeenCalledWith(
      FAKE_DB,
      expect.objectContaining({ providerMessageId: "sns-1", status: "failed" }),
    );
  });
});
