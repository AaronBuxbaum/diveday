import type { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { createBooking } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved, shops } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  clearAnswers,
  medicalReferralAnswers,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { waiverLinkDoor } from "./waiver-doors";
import { emailFreshWaiverLink } from "./waiver-issue";
import { issueAndDeliverPersonWaiver } from "./waiver-person-send";
import { completeWaiver } from "./waivers-completion";
import { recordMedicalEvaluation } from "./waivers-medical";
import { issueWaiverRequest } from "./waivers-requests";

const { sesSend } = vi.hoisted(() => ({
  sesSend: vi.fn<(command: SendEmailCommand) => Promise<{ MessageId: string }>>(),
}));
vi.mock("@aws-sdk/client-sesv2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sesv2")>();
  return {
    ...actual,
    SESv2Client: vi.fn().mockImplementation(function SESv2Client() {
      return { send: sesSend };
    }),
  };
});

const fileCtx = fileScopedShopContext();
afterEach(() => vi.unstubAllEnvs());

function tokenIn(text: string | undefined): string | null {
  return text?.match(/\/waivers\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
}

describe("a refused diver rescuing an old release link", () => {
  it("gets no fresh release that, signed clean, lifts the physician's no", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    vi.stubEnv("SES_AWS_REGION", "us-east-1");
    vi.stubEnv("SES_AWS_ACCESS_KEY_ID", "AKIA_TEST");
    vi.stubEnv("SES_AWS_SECRET_ACCESS_KEY", "test-secret");
    vi.stubEnv("SES_FROM_EMAIL", "shop@diveday.example");
    sesSend.mockResolvedValue({ MessageId: "rescue" });
    const { db, shop } = fileCtx;
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    const owner = (await listStaff(db, shop.id)).find((row) => row.roles.includes("owner"))?.person;
    if (!owner) throw new Error("demo owner missing");
    const now = nowDate();
    const weeksAgo = new Date(now.getTime() - 10 * DAY_MS);
    const disclosedAt = new Date(now.getTime() - 3 * 60 * 60 * 1000);

    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    let seat: { bookingId: string; personId: string; fullName: string; tripId: string } | null =
      null;
    let seatKey: Awaited<ReturnType<typeof issueWaiverRequest>> | null = null;
    for (const trip of trips) {
      for (const entry of await getTripRoster(db, shop.id, trip.id)) {
        const opened = await issueWaiverRequest(db, {
          shopId: shop.id,
          bookingId: entry.booking.id,
          now: disclosedAt,
        });
        if (opened.ok) {
          seat = {
            bookingId: entry.booking.id,
            personId: entry.person.id,
            fullName: entry.person.fullName,
            tripId: trip.id,
          };
          seatKey = opened;
          break;
        }
      }
      if (seat) break;
    }
    if (!seat || !seatKey?.ok) throw new Error("no demo seat with a release to sign");
    const email = `rescue-${seat.bookingId.slice(0, 8)}@dive.day`;
    await db
      .update(peopleWithRemoved)
      .set({ email })
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.id, seat.personId)));

    const urls: string[] = [];
    const provider: NotificationProvider = {
      async send(notification) {
        if (notification.kind === "waiver_request") urls.push(notification.completionUrl);
        return { status: "sent", providerMessageId: `ses-${urls.length}` };
      },
    };
    const first = await issueAndDeliverPersonWaiver(db, shop.id, seat.personId, {
      channel: "email",
      provider,
      now: weeksAgo,
    });
    expect(first).toMatchObject({ ok: true, delivery: "sent" });
    const oldToken = tokenIn(urls[0]);
    if (!oldToken) throw new Error("no link in the first mail");

    await completeWaiver(db, seatKey.key, {
      signerName: seat.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now: disclosedAt,
    });
    const answered = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: seat.personId,
      recordedByPersonId: owner.id,
      evaluatedOn: disclosedAt.toISOString().slice(0, 10),
      physicianName: "Dr. Imani Reyes",
      now: new Date(disclosedAt.getTime() + 60_000),
    });
    expect(answered).toMatchObject({ ok: true });
    let bookingId: string | null = null;
    for (const trip of trips) {
      if (trip.id === seat.tripId) continue;
      const booked = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: seat.fullName,
        email,
      });
      if (booked.ok) {
        bookingId = booked.bookingId;
        break;
      }
    }
    if (!bookingId) throw new Error("no second seat could be booked");
    const [second] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    expect(second?.personId).toBe(seat.personId);
    const blocked = async () =>
      (await getBookingReadiness(db, shop.id, bookingId))?.blockers.some(
        (blocker) => blocker.code === "medical_not_cleared",
      ) ?? false;
    expect(await blocked()).toBe(true);

    sesSend.mockClear();
    const rescue = await emailFreshWaiverLink(db, oldToken);
    const command = sesSend.mock.calls.at(-1)?.[0];
    const token = tokenIn(String(command?.input.Content?.Simple?.Body?.Html?.Data ?? ""));

    let clearedToBoard = false;
    if (token) {
      const door = await waiverLinkDoor(db, token);
      if (!door) throw new Error("mailed link has no door");
      await completeWaiver(db, door.key, {
        signerName: seat.fullName,
        agreed: true,
        medicalAnswers: clearAnswers,
      });
      clearedToBoard = !(await blocked());
    }

    expect({ rescue, linkMailed: Boolean(token), clearedToBoard }).toEqual({
      rescue: expect.not.stringMatching(/^sent$/),
      linkMailed: false,
      clearedToBoard: false,
    });
  });
});
