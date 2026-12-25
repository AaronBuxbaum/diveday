import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toEmail } from "@/lib/people/email";
import "@/test/fake-analytics";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { peopleWithRemoved, shops, waiverRecords } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { waiverLinkDoor } from "@/db/waivers/waiver-doors";
import { completeWaiver } from "@/db/waivers/waivers-completion";
import { recordMedicalEvaluation } from "@/db/waivers/waivers-medical";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { instance } from "@/test/narrow";
import {
  clearAnswers,
  medicalReferralAnswers,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { deliverSelfRegistrationWaiver, registerDiverAtShop } from "./self-registration";

const { sesSend } = vi.hoisted(() => ({ sesSend: vi.fn() }));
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

describe("a refused diver re-registering on the shop's public sign-up form", () => {
  it("gets no fresh release that, signed clean, lifts the physician's no", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    vi.stubEnv("SES_AWS_REGION", "us-east-1");
    vi.stubEnv("SES_AWS_ACCESS_KEY_ID", "AKIA_TEST");
    vi.stubEnv("SES_AWS_SECRET_ACCESS_KEY", "test-secret");
    vi.stubEnv("SES_FROM_EMAIL", "shop@diveday.example");
    sesSend.mockResolvedValue({ MessageId: "self-reg" });
    const { db, shop } = fileCtx;
    await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const trip = trips.find((row) => row.title === "Night Dive — City of Washington");
    if (!trip) throw new Error("demo trip missing");
    const entry = (await getTripRoster(db, shop.id, trip.id))[0];
    if (!entry) throw new Error("demo seat missing");
    const { booking } = entry;
    const [person] = await db
      .update(peopleWithRemoved)
      .set({ email: `refused-${booking.id.slice(0, 8)}@dive.day` })
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.id, entry.person.id)))
      .returning();
    if (!person?.email) throw new Error("demo person missing");
    const owner = (await listStaff(db, shop.id)).find((row) => row.roles.includes("owner"))?.person;
    if (!owner) throw new Error("demo owner missing");

    const disclosedAt = new Date(nowDate().getTime() - 3 * 60 * 60 * 1000);
    const release = await issueWaiverRequest(db, {
      shopId: shop.id,
      personId: person.id,
      now: disclosedAt,
    });
    if (!release.ok) throw new Error(`release refused: ${release.reason}`);
    await completeWaiver(db, release.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now: disclosedAt,
    });
    const answered = await recordMedicalEvaluation(db, {
      outcome: "not_cleared",
      shopId: shop.id,
      timeZone: shop.timezone,
      personId: person.id,
      recordedByPersonId: owner.id,
      evaluatedOn: disclosedAt.toISOString().slice(0, 10),
      physicianName: "Dr. Imani Reyes",
      now: new Date(disclosedAt.getTime() + 60_000),
    });
    expect(answered).toMatchObject({ ok: true });
    const blocked = async () =>
      (await getBookingReadiness(db, shop.id, booking.id))?.blockers.some(
        (blocker) => blocker.code === "medical_not_cleared",
      ) ?? false;
    expect(await blocked()).toBe(true);

    const { personId } = await registerDiverAtShop(db, {
      shopId: shop.id,
      fullName: person.fullName,
      email: toEmail(person.email),
    });
    expect(personId).toBe(person.id);
    sesSend.mockClear();
    await deliverSelfRegistrationWaiver(db, { shopId: shop.id, personId });

    const [refusal] = await db
      .select({ supersededAt: waiverRecords.supersededAt })
      .from(waiverRecords)
      .where(and(eq(waiverRecords.shopId, shop.id), eq(waiverRecords.id, release.recordId)));
    const mailed = sesSend.mock.calls.at(-1)?.[0];
    const command = mailed === undefined ? undefined : instance(mailed, SendEmailCommand);
    const token = String(command?.input.Content?.Simple?.Body?.Html?.Data ?? "").match(
      /\/waivers\/([A-Za-z0-9_-]+)/,
    )?.[1];

    let clearedToBoard = false;
    if (token) {
      const door = await waiverLinkDoor(db, token);
      if (!door) throw new Error("mailed link has no door");
      await completeWaiver(db, door.key, {
        signerName: person.fullName,
        agreed: true,
        medicalAnswers: clearAnswers,
      });
      clearedToBoard = !(await blocked());
    }

    expect({
      linkMailed: Boolean(token),
      refusalRetired: refusal?.supersededAt !== null,
      clearedToBoard,
    }).toEqual({ linkMailed: false, refusalRetired: false, clearedToBoard: false });
  });
});
