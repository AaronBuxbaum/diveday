import { describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import type { ReminderActionCode } from "@/lib/boarding/readiness-summary";
import { reminderSmsBody } from "./reminder-text";
import { smsPlainText, smsSegments } from "./sms";

/** The demo shop's busiest night-before: every optional fact present. */
const nightBefore = {
  shopName: "Blue Mantis Dive Co.",
  tripTitle: "Two-tank reef — Molasses & Christ of the Abyss",
  startsAt: new Date("2026-12-12T13:00:00Z"),
  endsAt: new Date("2026-12-12T17:30:00Z"),
  timezone: "America/New_York",
  lead: "day" as const,
  dockCallMinutes: 30,
  outstanding: ["waiver_pending", "payment_due"] as ReminderActionCode[],
  medicalReview: true,
  forecast: "2–3 ft seas, 78°F water, 60 ft visibility. Bring a light jacket.",
  whoToText: "+1 305 555 0142",
  diveMode: "boat" as const,
  meetingPoint: {
    label: "Dock B, slip 14",
    address: "85500 Overseas Hwy, Islamorada, FL",
    landmark: null,
    parking: null,
    mapQuery: null,
  },
  readinessUrl: "https://diveday.app/ready/3fa85f64-5717-4562-b3fc-2c963f66afa6",
};

describe("reminderSmsBody", () => {
  for (const [locale, facts] of [
    ["en-US", nightBefore],
    ["es-ES", nightBefore],
    ["en-US", { ...nightBefore, readinessUrl: undefined }],
    ["es-ES", { ...nightBefore, readinessUrl: undefined }],
  ] as const) {
    it(`keeps the night-before SMS to three GSM-7 parts with its STOP line (${locale}, ${facts.readinessUrl ? "linked" : "unlinked"})`, () => {
      const body = reminderSmsBody(locale, facts);
      const sent = smsPlainText(`${body} ${diverTranslator(locale)("notifications.sms.stopLine")}`);
      expect(smsSegments(sent)).toMatchObject({ encoding: "gsm7" });
      expect(smsSegments(sent).segments).toBeLessThanOrEqual(3);
    });
  }

  it("leaves the conditions, who to text, and the to-do to the email when the SMS has a link", () => {
    const body = reminderSmsBody("en-US", nightBefore);
    expect(body).toContain("Meet at Dock B, slip 14");
    expect(body).toContain(nightBefore.readinessUrl);
    expect(body).toContain("Reply LATE");
    expect(body).not.toContain("78°F");
    expect(body).not.toContain("555 0142");
    expect(body).not.toContain("sign-off");
  });

  it("names the to-do on an SMS with no link to the page that lists it", () => {
    const body = reminderSmsBody("en-US", { ...nightBefore, readinessUrl: undefined });
    expect(body).toContain("sign-off");
  });

  it("ends the SMS with the C and M offer now that a text reply is read", () => {
    const body = reminderSmsBody("en-US", nightBefore);
    expect(body.endsWith(diverTranslator("en-US")("notifications.replyKeyword.offer"))).toBe(true);
  });

  it("offers no C on an SMS with no link, a seat a reply cannot release", () => {
    const body = reminderSmsBody("en-US", { ...nightBefore, readinessUrl: undefined });
    expect(body).not.toContain(diverTranslator("en-US")("notifications.replyKeyword.offer"));
  });

  it("keeps the whole brief on WhatsApp, which bills nothing per part", () => {
    const body = reminderSmsBody("en-US", { ...nightBefore, chat: true });
    expect(body).toContain("78°F");
    expect(body).toContain("555 0142");
    expect(body).toContain("sign-off");
  });
});
