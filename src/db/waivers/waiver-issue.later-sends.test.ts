import type { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { shopStaffer } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import {
  emailFreshWaiverLink,
  issueAndDeliverPersonWaiver,
  issueWaiverOnJoin,
  sendReleasesOnceIdentityKnown,
} from "./waiver-issue";
import { completeWaiver, issueWaiverRequest, waiverLinkDoor } from "./waivers";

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

async function seededBooking(email: string | null = "delivered@dive.day") {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("demo trip missing");
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: email ?? "delivered@dive.day",
  });
  if (!outcome.ok) throw new Error(`booking failed: ${outcome.reason}`);
  if (email === null) {
    const [row] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, outcome.bookingId))
      .limit(1);
    if (row)
      await db
        .update(peopleWithRemoved)
        .set({ email: null })
        .where(eq(peopleWithRemoved.id, row.personId));
  }
  return { db, shop, trip, bookingId: outcome.bookingId };
}

const ctx = fileScopedShopContext({ realShop: true });

afterEach(() => {
  vi.unstubAllEnvs();
  sesSend.mockReset();
});

describe("emailFreshWaiverLink", () => {
  /** A diver with no seat, a release link to their release, and the instant it is dead. */
  async function expiredLink(email: string | null = "delivered@dive.day") {
    const { db, shop } = ctx;
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Nora Quinn", email })
      .returning();
    if (!person) throw new Error("person insert failed");
    const issued = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id });
    if (!issued.ok || issued.key.kind !== "release") throw new Error("expected a release link");
    const after = new Date(issued.key.expiresAt.getTime() + 1);
    return { db, shop, person, recordId: issued.recordId, token: issued.key.token, after };
  }

  function configureEmail() {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    vi.stubEnv("SES_AWS_REGION", "us-east-1");
    vi.stubEnv("SES_AWS_ACCESS_KEY_ID", "AKIA_TEST");
    vi.stubEnv("SES_AWS_SECRET_ACCESS_KEY", "test-secret");
    vi.stubEnv("SES_FROM_EMAIL", "shop@diveday.example");
    sesSend.mockResolvedValue({ MessageId: "ses-id" });
    return sesSend;
  }

  it("mails a replacement to the address on file and never hands one back", async () => {
    const send = configureEmail();
    const { db, token, after } = await expiredLink();

    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledOnce();
    // The whole point of the flow: a stale bearer URL triggers a delivery to
    // its owner and nothing more. Anything token-shaped in the return value
    // would hand fresh access to whoever is holding the dead link.
    const command = send.mock.calls[0]?.[0];
    expect(command.input.Destination?.ToAddresses).toEqual(["delivered@dive.day"]);
    const html = String(command.input.Content?.Simple?.Body?.Html?.Data);
    expect(html).toMatch(/\/waivers\/[A-Za-z0-9_-]+/);
    expect(html).not.toContain(token);
  });

  it("stays usable from the same dead URL after the first send", async () => {
    configureEmail();
    const { db, token, after } = await expiredLink();

    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("sent");
    expect(await waiverLinkDoor(db, token, { now: after })).toBeNull();
    // While the replacement is live, a second tap reports that rather than
    // issuing over it and killing the link the diver is using.
    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("current_link_live");
    // Once the replacement has died too, the same dead URL sends another.
    const afterReplacement = new Date(after.getTime() + 7 * 24 * 60 * 60 * 1000 + 1);
    await expect(emailFreshWaiverLink(db, token, afterReplacement)).resolves.toBe("sent");
  });

  it("refuses for a person the shop removed", async () => {
    configureEmail();
    const { db, person, token, after } = await expiredLink();
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: after })
      .where(eq(peopleWithRemoved.id, person.id));

    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("unavailable");
  });

  it("reports a signature already on file instead of mailing a pointless link", async () => {
    configureEmail();
    const { db, shop, person, recordId, token, after } = await expiredLink();
    // The stale link's release was replaced and the replacement signed: the
    // diver signed something the stale URL no longer points at.
    await db
      .update(waiverRecords)
      .set({ supersededAt: after })
      .where(eq(waiverRecords.id, recordId));
    const fresh = await issueWaiverRequest(db, {
      shopId: shop.id,
      personId: person.id,
      now: after,
    });
    if (!fresh.ok) throw new Error(`issue failed: ${fresh.reason}`);
    await completeWaiver(db, fresh.key, {
      signerName: "Nora Quinn",
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
      now: after,
    });

    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("already_signed");
  });

  it("says so plainly when there is no address to send to", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    const { db, token, after } = await expiredLink(null);

    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("no_email");
  });

  it("never claims mail is on its way when nothing left the building", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    vi.stubEnv("SES_AWS_REGION", "");
    vi.stubEnv("SES_FROM_EMAIL", "");
    const { db, token, after } = await expiredLink();

    await expect(emailFreshWaiverLink(db, token, after)).resolves.toBe("failed");
  });

  it("refuses a live link, a counter link and a token that matches nothing", async () => {
    const send = configureEmail();
    const { db, shop, person, token, after } = await expiredLink();
    await expect(emailFreshWaiverLink(db, token)).resolves.toBe("unavailable");
    await expect(emailFreshWaiverLink(db, `${token}tampered`, after)).resolves.toBe("unavailable");
    const copied = await issueAndDeliverPersonWaiver(db, shop.id, person.id, {
      channel: "link",
      actorPersonId: await shopStaffer(db, shop.id),
    });
    if (!copied.ok || !copied.token) throw new Error("copy link refused");
    const dead = new Date(nowDate().getTime() + 31 * 60 * 1000);
    await expect(emailFreshWaiverLink(db, copied.token, dead)).resolves.toBe("unavailable");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("issueWaiverOnJoin", () => {
  async function pendingWaiverCount(
    db: Awaited<ReturnType<typeof seededBooking>>["db"],
    bookingId: string,
  ) {
    const rows = await db
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(eq(waiverRecords.bookingId, bookingId));
    return rows.length;
  }

  it("issues a waiver the moment a diver joins a waiver-required trip", async () => {
    const { db, shop, bookingId } = await seededBooking();
    const result = await issueWaiverOnJoin(db, shop.id, bookingId);
    expect(result).toMatchObject({ ok: true });
    expect(await pendingWaiverCount(db, bookingId)).toBe(1);
  });

  it("is idempotent — a second join does not stack a second link", async () => {
    const { db, shop, bookingId } = await seededBooking();
    await issueWaiverOnJoin(db, shop.id, bookingId);
    const second = await issueWaiverOnJoin(db, shop.id, bookingId);
    expect(second).toBeNull();
    expect(await pendingWaiverCount(db, bookingId)).toBe(1);
  });

  it("skips a diver already covered by a current signature (sign-once)", async () => {
    const { db, shop, bookingId } = await seededBooking();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
    await completeWaiver(db, issued.key, {
      signerName: "Nora Quinn",
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    const result = await issueWaiverOnJoin(db, shop.id, bookingId);
    expect(result).toBeNull();
  });

  it("sends nothing on a held seat, and owes nothing until the desk confirms (issue #2125)", async () => {
    // The link would open on a record that may be somebody else's. Once the
    // desk confirms, the same call sends it.
    const { db, shop, bookingId } = await seededBooking();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Tom Quinn" })
      .where(eq(bookings.id, bookingId));
    expect(await issueWaiverOnJoin(db, shop.id, bookingId)).toBeNull();
    expect(await pendingWaiverCount(db, bookingId)).toBe(0);

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null, identityBookedAs: null })
      .where(eq(bookings.id, bookingId));
    expect(await issueWaiverOnJoin(db, shop.id, bookingId)).toMatchObject({ ok: true });
  });
});

/**
 * **Confirm and split say what happened to the release**. A held seat was sent nothing; once the
 * desk knows who it
 * is the release goes out, and the notice says whether it reached anyone, so
 * a diver nobody could reach is handed a device or paper at the counter
 * rather than assumed to be signing at home. Every seat a split moved is sent
 * one too (security review).
 */
describe("sendReleasesOnceIdentityKnown", () => {
  function stubSes() {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    vi.stubEnv("SES_AWS_REGION", "us-east-1");
    vi.stubEnv("SES_AWS_ACCESS_KEY_ID", "AKIA_TEST");
    vi.stubEnv("SES_AWS_SECRET_ACCESS_KEY", "test-secret");
    vi.stubEnv("SES_FROM_EMAIL", "shop@diveday.example");
    sesSend.mockResolvedValue({ MessageId: "identity-release" });
  }

  it("says sent when every seat's release went out", async () => {
    stubSes();
    const { db, shop, bookingId } = await seededBooking();
    expect(await sendReleasesOnceIdentityKnown(db, shop.id, [bookingId])).toBe("sent");
  });

  it("says ready when a seat has nowhere to send it, so the counter hands it over", async () => {
    stubSes();
    const { db, shop, bookingId } = await seededBooking(null);
    expect(await sendReleasesOnceIdentityKnown(db, shop.id, [bookingId])).toBe("ready");
  });

  it("says not_needed when no seat owes a release", async () => {
    const { db, shop, bookingId } = await seededBooking();
    await issueWaiverOnJoin(db, shop.id, bookingId);
    expect(await sendReleasesOnceIdentityKnown(db, shop.id, [bookingId])).toBe("not_needed");
  });
});
