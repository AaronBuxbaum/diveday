import { PublishCommand } from "@aws-sdk/client-sns";
import { describe, expect, it, vi } from "vitest";
import { instance } from "@/test/narrow";
import { reminderTexts } from "./render";
import {
  smsPlainText,
  smsProviderFromEnvironment,
  smsRecipient,
  smsSegments,
  snsSmsProvider,
} from "./sms";

describe("smsRecipient", () => {
  it("accepts and cleans an E.164 number", () => {
    expect(smsRecipient("+1 (305) 555-1234")).toBe("+13055551234");
    expect(smsRecipient("+13055551234")).toBe("+13055551234");
    expect(smsRecipient("+44 (0)20 7946 0958")).toBe("+442079460958");
  });

  it("rejects anything without an unambiguous country code", () => {
    expect(smsRecipient("305-555-1234")).toBeNull();
    expect(smsRecipient("555-1234")).toBeNull();
    expect(smsRecipient("")).toBeNull();
    expect(smsRecipient(null)).toBeNull();
    expect(smsRecipient(undefined)).toBeNull();
  });
});

describe("smsPlainText and smsSegments (notifications-08)", () => {
  it("folds the bundles' typography into GSM-7", () => {
    expect(smsPlainText("Reef Runner — Molasses: we’re “on”, 7:30–11:00… 26°C")).toBe(
      `Reef Runner - Molasses: we're "on", 7:30-11:00... 26C`,
    );
  });

  it("folds the Spanish accents GSM-7 lacks and keeps the ones it has", () => {
    const folded = smsPlainText("¿Llegas tarde? Sale mañana sáb. Preséntate allí, Ópera, Únete");
    expect(folded).toBe("¿Llegas tarde? Sale mañana sab. Preséntate alli, Opera, Unete");
    expect(smsSegments(folded).encoding).toBe("gsm7");
  });

  it("counts 160 GSM-7 characters as one segment and 153 a part after that", () => {
    expect(smsSegments("a".repeat(160))).toEqual({ encoding: "gsm7", segments: 1 });
    expect(smsSegments("a".repeat(161))).toEqual({ encoding: "gsm7", segments: 2 });
    // An extension character costs two septets.
    expect(smsSegments(`${"a".repeat(159)}€`)).toEqual({ encoding: "gsm7", segments: 2 });
  });

  it("counts a text with a character outside GSM-7 as UCS-2, 70 a segment", () => {
    expect(smsSegments("Hola 😀")).toEqual({ encoding: "ucs2", segments: 1 });
    expect(smsSegments(`${"a".repeat(70)}ç`.replace("ç", "ł"))).toEqual({
      encoding: "ucs2",
      segments: 2,
    });
  });

  it("keeps a demo night-before text in GSM-7 once folded", () => {
    const { sms } = reminderTexts("en-US", {
      shopName: "Blue Mantis Divers",
      tripTitle: "Two-Tank Reef — Molasses & French",
      startsAt: new Date("2026-07-21T11:30:00.000Z"),
      endsAt: new Date("2026-07-21T15:30:00.000Z"),
      timezone: "America/New_York",
      lead: "day",
      dockCallMinutes: 30,
      outstanding: [],
      medicalReview: false,
      forecast: "Calm seas, 28°C water, 20 m visibility.",
      whoToText: "+1 305 555 0100",
      materials: [],
      courseSession: false,
      diveMode: "boat",
      meetingPoint: {
        label: "Dock B",
        address: "1 Ocean Dr",
        landmark: null,
        parking: null,
        mapQuery: null,
      },
      readinessUrl: "https://dive.day/ready/abc",
    });
    expect(smsSegments(sms).encoding).toBe("ucs2");
    expect(smsSegments(smsPlainText(sms)).encoding).toBe("gsm7");
  });
});

const message = { to: "+13055551234", body: "See you Saturday" };

const snsConfig = {
  region: "us-east-1",
  accessKeyId: "AKIA_TEST",
  secretAccessKey: "test-secret",
};

describe("snsSmsProvider (ADR 20260802-sns-sms-adapter)", () => {
  it("publishes through the injected SNS client and returns its message id", async () => {
    const client = { send: vi.fn().mockResolvedValue({ MessageId: "sns-message-id" }) };
    const provider = snsSmsProvider(snsConfig, { client });

    await expect(provider.send(message)).resolves.toEqual({
      status: "sent",
      providerMessageId: "sns-message-id",
    });
    expect(client.send).toHaveBeenCalledTimes(1);
    const command = instance(client.send.mock.calls[0]?.[0], PublishCommand);
    expect(command.input).toMatchObject({
      PhoneNumber: "+13055551234",
      Message: "See you Saturday",
      MessageAttributes: {
        "AWS.SNS.SMS.SMSType": { DataType: "String", StringValue: "Transactional" },
      },
    });
    expect(command.input.MessageAttributes).not.toHaveProperty("AWS.SNS.SMS.SenderID");
  });

  it("sends a no-break space as a plain one, so a date does not cost the text its GSM-7 encoding", async () => {
    // The date and time formatters bind "Jul 21" and "7:05 AM EDT" with U+00A0
    // so a page never breaks inside them. GSM-7 has no U+00A0: one in the body
    // would send the whole reminder as UCS-2, 70 characters a segment instead
    // of 160. A text message does not wrap the way a page does.
    const client = { send: vi.fn().mockResolvedValue({ MessageId: "sns-message-id" }) };
    const provider = snsSmsProvider(snsConfig, { client });

    await provider.send({
      to: "+13055551234",
      body: "Sails Tue, Jul\u00A021, 7:05\u202FAM\u00A0EDT",
    });
    const command = instance(client.send.mock.calls[0]?.[0], PublishCommand);
    expect(command.input.Message).toBe("Sails Tue, Jul 21, 7:05 AM EDT");
  });

  it("sets a sender ID attribute when one is configured", async () => {
    const client = { send: vi.fn().mockResolvedValue({ MessageId: "sns-message-id" }) };
    const provider = snsSmsProvider({ ...snsConfig, senderId: "DiveDay" }, { client });

    await provider.send(message);
    const command = instance(client.send.mock.calls[0]?.[0], PublishCommand);
    expect(command.input.MessageAttributes?.["AWS.SNS.SMS.SenderID"]).toEqual({
      DataType: "String",
      StringValue: "DiveDay",
    });
  });

  it("treats a response with no MessageId as a retryable failure", async () => {
    const client = { send: vi.fn().mockResolvedValue({}) };
    const provider = snsSmsProvider(snsConfig, { client });

    await expect(provider.send(message)).resolves.toEqual({
      status: "failed",
      retryable: true,
      errorCode: "invalid_response",
    });
  });

  it("marks a thrown 4xx SNS error as non-retryable and surfaces its code", async () => {
    const error = Object.assign(new Error("Invalid parameter: PhoneNumber Reason: +15550100"), {
      name: "InvalidParameterException",
      $metadata: { httpStatusCode: 400 },
    });
    const client = { send: vi.fn().mockRejectedValue(error) };
    const provider = snsSmsProvider(snsConfig, { client });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const delivery = await provider.send(message);
      expect(delivery).toEqual({
        status: "failed",
        retryable: false,
        httpStatus: 400,
        errorCode: "InvalidParameterException",
      });
      expect(JSON.stringify(delivery)).not.toContain("+15550100");
      expect(warn.mock.calls.flat().join(" ")).not.toContain("+15550100");
    } finally {
      warn.mockRestore();
    }
  });

  it("marks a thrown throttling error as retryable", async () => {
    const error = Object.assign(new Error("Rate exceeded"), {
      name: "ThrottledException",
      $metadata: { httpStatusCode: 429 },
    });
    const client = { send: vi.fn().mockRejectedValue(error) };
    const provider = snsSmsProvider(snsConfig, { client });

    await expect(provider.send(message)).resolves.toMatchObject({
      status: "failed",
      retryable: true,
      httpStatus: 429,
    });
  });

  it("marks a 400 Throttling answer as retryable", async () => {
    const error = Object.assign(new Error("Rate exceeded"), {
      name: "Throttling",
      $metadata: { httpStatusCode: 400 },
    });
    const client = { send: vi.fn().mockRejectedValue(error) };
    const provider = snsSmsProvider(snsConfig, { client });

    await expect(provider.send(message)).resolves.toMatchObject({
      status: "failed",
      retryable: true,
      httpStatus: 400,
      errorCode: "Throttling",
    });
  });

  it("marks a thrown 5xx SNS error as retryable", async () => {
    const error = Object.assign(new Error("Internal error"), {
      name: "InternalErrorException",
      $metadata: { httpStatusCode: 500 },
    });
    const client = { send: vi.fn().mockRejectedValue(error) };
    const provider = snsSmsProvider(snsConfig, { client });

    await expect(provider.send(message)).resolves.toMatchObject({
      status: "failed",
      retryable: true,
      httpStatus: 500,
    });
  });

  it("treats a network-level failure with no $metadata as retryable", async () => {
    const cause = Object.assign(new Error("connect ECONNRESET 10.0.0.1"), { code: "ECONNRESET" });
    const client = { send: vi.fn().mockRejectedValue(new TypeError("fetch failed", { cause })) };
    const provider = snsSmsProvider(snsConfig, { client });

    await expect(provider.send(message)).resolves.toEqual({
      status: "failed",
      retryable: true,
      errorCode: "network_error",
      detail: "ECONNRESET",
    });
  });
});

describe("smsProviderFromEnvironment", () => {
  it("disables (not_configured) when credentials are absent", async () => {
    const provider = smsProviderFromEnvironment({});
    expect(await provider.send(message)).toEqual({ status: "not_configured" });
  });

  it("builds a live SNS provider when credentials are present", async () => {
    const client = { send: vi.fn().mockResolvedValue({ MessageId: "sns-env" }) };
    const provider = smsProviderFromEnvironment(
      {
        SNS_AWS_REGION: "us-east-1",
        SNS_AWS_ACCESS_KEY_ID: "AKIA_ENV",
        SNS_AWS_SECRET_ACCESS_KEY: "env-secret",
      },
      { client },
    );
    expect(await provider.send(message)).toEqual({ status: "sent", providerMessageId: "sns-env" });
  });
});
