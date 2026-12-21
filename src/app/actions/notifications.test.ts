import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/fake-analytics";
import { getDb } from "@/db/client";
import { signInAtFakeGate } from "@/test/fake-session";
import "@/test/harness";

vi.mock("@/db/messages/notifications", () => ({ retryBookingConfirmation: vi.fn() }));
vi.mock("@/db/messages/notification-deliveries", () => ({
  listNotificationDeliveryIssues: vi.fn(),
}));

import { listNotificationDeliveryIssues } from "@/db/messages/notification-deliveries";
import { retryBookingConfirmation } from "@/db/messages/notifications";
import { aPerson } from "@/test/diver-profile";
import { aBooking } from "@/test/roster";
import { aTripRow } from "@/test/trip";
import { resendConfirmationAction } from "./notifications";

type Issue = Awaited<ReturnType<typeof listNotificationDeliveryIssues>>[number];

function issue(bookingId: string, kind: Issue["delivery"]["kind"] = "booking_confirmation"): Issue {
  return {
    delivery: {
      id: `delivery-${bookingId}`,
      shopId: "shop-1",
      bookingId,
      kind,
      channel: "email",
      status: "failed",
      providerMessageId: null,
      providerStatus: null,
      providerStatusAt: null,
      providerDetail: null,
      sendHttpStatus: null,
      sendErrorCode: null,
      sendError: null,
      attemptedAt: new Date("2026-07-01T12:00:00Z"),
      supersededAt: null,
      createdAt: new Date("2026-07-01T12:00:00Z"),
    },
    booking: aBooking({ id: bookingId }),
    person: aPerson(),
    trip: aTripRow(),
  };
}

function form(...bookingIds: string[]): FormData {
  const data = new FormData();
  for (const id of bookingIds) data.append("bookingId", id);
  return data;
}

const SENT = { status: "sent", providerMessageId: "m1", carriedSignStep: false } as const;
const FAILED = {
  status: "failed",
  retryable: false,
  errorCode: "test",
  carriedSignStep: false,
} as const;

const idle = { status: "idle" } as const;

/**
 * **A batched resend sends only what the Today queue says failed.** The row posts booking ids, and
 * a post is something anybody signed in can forge: the action re-derives the set from the failed
 * deliveries, so an id the queue never offered sends nothing.
 */
describe("resendConfirmationAction", () => {
  beforeEach(() => {
    vi.mocked(listNotificationDeliveryIssues).mockReset();
    vi.mocked(retryBookingConfirmation).mockReset();
    vi.mocked(retryBookingConfirmation).mockResolvedValue(SENT);
  });

  it("resends every failed confirmation a batched row stands for", async () => {
    vi.mocked(listNotificationDeliveryIssues).mockResolvedValue([issue("b1"), issue("b2")]);
    await expect(resendConfirmationAction(idle, form("b1", "b2"))).resolves.toEqual({
      status: "sent",
    });
    expect(vi.mocked(retryBookingConfirmation).mock.calls.map((call) => call[2])).toEqual([
      "b1",
      "b2",
    ]);
  });

  it("skips an id with no failed confirmation, and a waiver link's failure", async () => {
    vi.mocked(listNotificationDeliveryIssues).mockResolvedValue([
      issue("b1"),
      issue("b2", "waiver_request"),
    ]);
    await resendConfirmationAction(idle, form("b1", "b2", "forged"));
    expect(vi.mocked(retryBookingConfirmation).mock.calls.map((call) => call[2])).toEqual(["b1"]);
  });

  it("sends nothing when no posted id is on the failed list", async () => {
    vi.mocked(listNotificationDeliveryIssues).mockResolvedValue([]);
    await expect(resendConfirmationAction(idle, form("forged"))).resolves.toEqual({
      status: "error",
      reason: "invalid",
    });
    expect(retryBookingConfirmation).not.toHaveBeenCalled();
  });

  it("refuses a post naming more bookings than a batch can hold, whole", async () => {
    const ids = Array.from({ length: 51 }, (_, index) => `b${index}`);
    vi.mocked(listNotificationDeliveryIssues).mockResolvedValue(ids.map((id) => issue(id)));
    await expect(resendConfirmationAction(idle, form(...ids))).resolves.toEqual({
      status: "error",
      reason: "invalid",
    });
    expect(retryBookingConfirmation).not.toHaveBeenCalled();
  });

  it("reports a failure when any one of the batch did not send", async () => {
    vi.mocked(listNotificationDeliveryIssues).mockResolvedValue([issue("b1"), issue("b2")]);
    vi.mocked(retryBookingConfirmation).mockResolvedValueOnce(SENT).mockResolvedValueOnce(FAILED);
    await expect(resendConfirmationAction(idle, form("b1", "b2"))).resolves.toEqual({
      status: "error",
      reason: "failed",
    });
  });
});

beforeEach(() => {
  signInAtFakeGate("owner", { personId: "person-1", shop: { id: "shop-1", slug: "blue-mantis" } });
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});
