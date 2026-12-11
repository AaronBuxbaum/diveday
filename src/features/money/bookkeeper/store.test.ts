import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  activityEventsAllAudiences,
  peopleWithRemoved,
  personRoles,
  shops,
  userAccounts,
} from "@/db/schema/index";
import { issueShoreAlertStopToken } from "@/features/safety/shore-alert-tokens";
import { unseededTestDb } from "@/test/db";
import {
  bookkeeperNoticeRecipients,
  checkBookkeeperConfirmation,
  claimBookkeeperMonth,
  consumeBookkeeperConfirmation,
  isBookkeeperToken,
  issueBookkeeperConfirmation,
  keepOnlyNewestBookkeeperStop,
  listBookkeeperShops,
  readBookkeeper,
  releaseBookkeeperMonth,
  resolveBookkeeperStopToken,
  setBookkeeper,
  stopBookkeeperByToken,
  wasBookkeeperConfirmed,
} from "./store";

/**
 * The bookkeeper's address, its confirmation and the month-end claim, over an unseeded database so
 * every shop
 * is the test's own.
 */

const TZ = "America/New_York";
const PERSON = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const OCT_20 = new Date("2026-10-20T15:00:00Z");
const BOOKS = "books@example.com";

async function shopRow(db: AppDb, slug: string, values: Partial<typeof shops.$inferInsert> = {}) {
  const [row] = await db
    .insert(shops)
    .values({ name: slug, slug, timezone: TZ, ...values })
    .returning();
  if (!row) throw new Error("shop insert failed");
  return row.id;
}

const rowOf = async (db: AppDb, shopId: string) =>
  (await db.select().from(shops).where(eq(shops.id, shopId)))[0];

const set = (db: AppDb, shopId: string, email: string | null, personId = PERSON, now = OCT_20) =>
  setBookkeeper(db, { shopId, timeZone: TZ, email, personId, now });

/** Sets the address and confirms it through its link. */
async function confirmed(db: AppDb, shopId: string, email = BOOKS, now = OCT_20) {
  await set(db, shopId, email, PERSON, now);
  const issued = await issueBookkeeperConfirmation(db, { shopId, email, now });
  if (!issued) throw new Error("no link");
  await consumeBookkeeperConfirmation(db, { token: issued.token, now, origin: null });
  return issued.token;
}

/** A claim for the address on file, set by `PERSON`: the stop token, or null when lost. */
const claim = (db: AppDb, shopId: string, month: string, over: { email?: string } = {}) =>
  claimBookkeeperMonth(db, {
    shopId,
    email: over.email ?? BOOKS,
    setByPersonId: PERSON,
    month,
  });

/** A staff member with a login, holding `role`, in `shopId`. */
async function staffer(
  db: AppDb,
  shopId: string,
  input: { name: string; email: string; role: "owner" | "manager"; status?: "active" | "disabled" },
) {
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName: input.name, email: input.email })
    .returning();
  if (!person) throw new Error("person insert failed");
  await db.insert(personRoles).values({ personId: person.id, role: input.role });
  await db
    .insert(userAccounts)
    .values({ personId: person.id, email: input.email, status: input.status ?? "active" });
  return person.id;
}

describe("setBookkeeper", () => {
  it("keeps who set the address and when, unconfirmed, and counts the month due as sent", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-set");
    expect(await set(db, shopId, BOOKS)).toEqual({ change: "set", confirmed: false });
    expect(await readBookkeeper(db, shopId)).toMatchObject({
      email: BOOKS,
      setAt: OCT_20,
      setByPersonId: PERSON,
      confirmedAt: null,
    });
    expect((await rowOf(db, shopId))?.bookkeeperSentMonth).toBe("2026-09");
    // The setter saving it again before anyone else does is a plain re-save.
    expect(await set(db, shopId, BOOKS)).toEqual({ change: "resaved", confirmed: false });
  });

  it("clears the address, its provenance, its confirmation, its link and the claim together", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-clear");
    await confirmed(db, shopId);
    const won = await claim(db, shopId, "2026-10");
    if (!won) throw new Error("no claim");
    expect(await set(db, shopId, null)).toEqual({ change: "cleared", confirmed: false });
    expect(await readBookkeeper(db, shopId)).toBeNull();
    expect(await rowOf(db, shopId)).toMatchObject({
      bookkeeperSentMonth: null,
      bookkeeperConfirmedAt: null,
      bookkeeperConfirmTokenHash: null,
      bookkeeperConfirmExpiresAt: null,
    });
    // The month-end link is withdrawn with the address.
    expect(await resolveBookkeeperStopToken(db, won.stopToken)).toBeNull();
    expect(await set(db, shopId, null)).toEqual({ change: "none", confirmed: false });
  });

  it("re-records the saver of the same address, leaving the claim and the confirmation alone", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-same");
    await confirmed(db, shopId);
    expect(await claim(db, shopId, "2026-10")).not.toBeNull();
    const later = new Date("2026-11-05T15:00:00Z");
    // Someone else standing behind it is its own change (second-pass F1)…
    expect(await set(db, shopId, BOOKS, OTHER, later)).toEqual({
      change: "vouched",
      confirmed: true,
    });
    // …and the same person saving it again is not.
    expect(await set(db, shopId, BOOKS, OTHER, later)).toEqual({
      change: "resaved",
      confirmed: true,
    });
    expect(await rowOf(db, shopId)).toMatchObject({
      bookkeeperSentMonth: "2026-10",
      bookkeeperEmailSetByPersonId: OTHER,
      bookkeeperEmailSetAt: later,
    });
    expect((await readBookkeeper(db, shopId))?.confirmedAt).toEqual(OCT_20);
  });

  it("drops the confirmation when the address changes, and the new address is still listed (issue #4061)", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-change");
    const oldLink = await confirmed(db, shopId);
    expect(await set(db, shopId, "new@example.com")).toEqual({
      change: "changed",
      confirmed: false,
    });
    expect((await readBookkeeper(db, shopId))?.confirmedAt).toBeNull();
    expect((await listBookkeeperShops(db)).map((shop) => shop.email)).toEqual(["new@example.com"]);
    // The old link is gone with its address.
    expect(await isBookkeeperToken(db, { token: oldLink })).toBe(false);
  });

  it("refuses an address with no record of who set it, and a confirmation with no address", async () => {
    const db = await unseededTestDb();
    await expect(shopRow(db, "books-bare", { bookkeeperEmail: BOOKS })).rejects.toThrow();
    await expect(shopRow(db, "books-orphan", { bookkeeperConfirmedAt: OCT_20 })).rejects.toThrow();
  });
});

describe("the confirm link", () => {
  it("confirms only the address it was minted for, once, before it expires", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-link");
    await set(db, shopId, BOOKS);
    expect(
      await issueBookkeeperConfirmation(db, { shopId, email: "x@example.com", now: OCT_20 }),
    ).toBeNull();
    const issued = await issueBookkeeperConfirmation(db, { shopId, email: BOOKS, now: OCT_20 });
    if (!issued) throw new Error("no link");
    expect(await checkBookkeeperConfirmation(db, { token: issued.token, now: OCT_20 })).toEqual({
      shopName: "books-link",
      email: BOOKS,
    });
    // Past its week, it confirms nothing.
    const late = new Date(issued.expiresAt.getTime() + 1);
    expect(
      await consumeBookkeeperConfirmation(db, { token: issued.token, now: late, origin: null }),
    ).toBeNull();
    expect(
      await consumeBookkeeperConfirmation(db, { token: issued.token, now: OCT_20, origin: null }),
    ).toEqual({ shopId });
    expect(await wasBookkeeperConfirmed(db, { token: issued.token })).toEqual({
      shopName: "books-link",
    });
    expect(
      await consumeBookkeeperConfirmation(db, { token: issued.token, now: OCT_20, origin: null }),
    ).toBeNull();
    // A confirmed address mints no second link.
    expect(await issueBookkeeperConfirmation(db, { shopId, email: BOOKS, now: OCT_20 })).toBeNull();
  });

  it("is replaced by a newer link", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-relink");
    await set(db, shopId, BOOKS);
    const first = await issueBookkeeperConfirmation(db, { shopId, email: BOOKS, now: OCT_20 });
    const second = await issueBookkeeperConfirmation(db, { shopId, email: BOOKS, now: OCT_20 });
    if (!first || !second) throw new Error("no link");
    expect(
      await consumeBookkeeperConfirmation(db, { token: first.token, now: OCT_20, origin: null }),
    ).toBeNull();
    expect(
      await consumeBookkeeperConfirmation(db, { token: second.token, now: OCT_20, origin: null }),
    ).toEqual({ shopId });
  });

  it("leaves the month claim alone however late the link is used (issue #4061)", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-late");
    // Set on 20 October (October counts from the next 2nd); its link is used 10 December.
    await set(db, shopId, BOOKS);
    const late = new Date("2026-12-10T15:00:00Z");
    const issued = await issueBookkeeperConfirmation(db, { shopId, email: BOOKS, now: OCT_20 });
    await consumeBookkeeperConfirmation(db, {
      token: issued?.token ?? "",
      now: OCT_20,
      origin: null,
    });
    expect((await rowOf(db, shopId))?.bookkeeperSentMonth).toBe("2026-09");
    expect(late.getTime()).toBeGreaterThan(OCT_20.getTime());
  });
});

describe("the month-end claim", () => {
  it("is won once per month, from the save, and only for the address still on file (issue #4061)", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-claim");
    await set(db, shopId, BOOKS);
    // Unconfirmed is claimable; confirmation is a badge.
    expect(await claim(db, shopId, "2026-10", { email: "old@example.com" })).toBeNull();
    const won = await claim(db, shopId, "2026-10");
    if (!won) throw new Error("no claim");
    expect(await claim(db, shopId, "2026-10")).toBeNull();
    // A failed send gives it back, and the next pass wins it again.
    await releaseBookkeeperMonth(db, {
      shopId,
      month: "2026-10",
      email: BOOKS,
      claimedUnder: won.claimedUnder,
      previous: "2026-09",
    });
    expect((await rowOf(db, shopId))?.bookkeeperSentMonth).toBe("2026-09");
    expect(await claim(db, shopId, "2026-10")).not.toBeNull();
  });

  it("is lost when someone else has stood behind the address since the check (second-pass N4)", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-setter");
    await confirmed(db, shopId);
    await set(db, shopId, BOOKS, OTHER);
    expect(await claim(db, shopId, "2026-10")).toBeNull();
    expect(
      await claimBookkeeperMonth(db, {
        shopId,
        email: BOOKS,
        setByPersonId: OTHER,
        month: "2026-10",
      }),
    ).not.toBeNull();
  });

  it("never gives a failed month back onto an address changed mid-send (third-pass N1)", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-midsend");
    await confirmed(db, shopId);
    const november = await claim(db, shopId, "2026-11");
    if (!november) throw new Error("no claim");
    const december = await claim(db, shopId, "2026-12");
    if (!december) throw new Error("no claim");
    // While December's send to BOOKS is out, a manager points it at a new
    // address, landing on the same month; then the send fails.
    await set(db, shopId, "new@example.com");
    await db.update(shops).set({ bookkeeperSentMonth: "2026-12" }).where(eq(shops.id, shopId));
    const before = await rowOf(db, shopId);
    await releaseBookkeeperMonth(db, {
      shopId,
      month: "2026-12",
      email: BOOKS,
      claimedUnder: december.claimedUnder,
      previous: "2026-11",
    });
    const after = await rowOf(db, shopId);
    expect(after?.bookkeeperEmail).toBe("new@example.com");
    expect(after?.bookkeeperSentMonth).toBe(before?.bookkeeperSentMonth);
    // So the old recipient's November link stops nothing on the new address.
    expect(await stopBookkeeperByToken(db, { token: november.stopToken, origin: null })).toBeNull();
    expect((await readBookkeeper(db, shopId))?.email).toBe("new@example.com");
  });

  it("never gives a month back onto the same address confirmed again since (issue #3721)", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-reconfirmed");
    await confirmed(db, shopId);
    const december = await claim(db, shopId, "2026-12");
    if (!december) throw new Error("no claim");
    // Away and back to the same address, confirmed afresh, mid-send.
    await set(db, shopId, "new@example.com");
    await confirmed(db, shopId, BOOKS, new Date("2026-10-21T15:00:00Z"));
    await db.update(shops).set({ bookkeeperSentMonth: "2026-12" }).where(eq(shops.id, shopId));
    await releaseBookkeeperMonth(db, {
      shopId,
      month: "2026-12",
      email: BOOKS,
      claimedUnder: december.claimedUnder,
      previous: "2026-11",
    });
    expect((await rowOf(db, shopId))?.bookkeeperSentMonth).toBe("2026-12");
  });

  it("lists real shops with an address, confirmed or not, never a demo shop (issue #4061)", async () => {
    const db = await unseededTestDb();
    const real = await shopRow(db, "books-real");
    const demo = await shopRow(db, "books-demo", { isDemo: true });
    const waiting = await shopRow(db, "books-waiting");
    await shopRow(db, "books-none");
    await confirmed(db, real);
    await confirmed(db, demo);
    await set(db, waiting, BOOKS);
    expect((await listBookkeeperShops(db)).map((shop) => shop.id).sort()).toEqual(
      [real, waiting].sort(),
    );
  });
});

describe("the stop link (second-pass N1)", () => {
  async function stopLines(db: AppDb, shopId: string) {
    return db
      .select({
        code: activityEventsAllAudiences.code,
        reason: activityEventsAllAudiences.systemReason,
      })
      .from(activityEventsAllAudiences)
      .where(eq(activityEventsAllAudiences.shopId, shopId));
  }

  it("stops the address it went to once, logs it with no actor, and reads back as stopped", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-stop");
    await confirmed(db, shopId);
    const won = await claim(db, shopId, "2026-10");
    if (!won) throw new Error("no claim");
    expect(await resolveBookkeeperStopToken(db, won.stopToken)).toEqual({
      shopName: "books-stop",
      alreadyStopped: false,
    });
    expect(
      await stopBookkeeperByToken(db, { token: won.stopToken, now: OCT_20, origin: null }),
    ).toEqual({ shopName: "books-stop", alreadyStopped: false });
    expect(await readBookkeeper(db, shopId)).toBeNull();
    expect(await listBookkeeperShops(db)).toEqual([]);
    expect(await stopLines(db, shopId)).toEqual([
      { code: "bookkeeper_email_stopped", reason: "bookkeeper_stopped" },
    ]);
    // A second click says so, and writes nothing more.
    expect(
      await stopBookkeeperByToken(db, { token: won.stopToken, now: OCT_20, origin: null }),
    ).toEqual({ shopName: "books-stop", alreadyStopped: true });
    expect(await stopLines(db, shopId)).toHaveLength(1);
    expect(await resolveBookkeeperStopToken(db, "not-a-token")).toBeNull();
  });

  it("works only from the newest delivered email, and never on an address set after it", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-stop-old");
    await confirmed(db, shopId);
    const october = await claim(db, shopId, "2026-10");
    if (!october) throw new Error("no claim");
    await keepOnlyNewestBookkeeperStop(db, { shopId, stopToken: october.stopToken });
    const november = await claim(db, shopId, "2026-11");
    if (!november) throw new Error("no claim");
    // November's email is delivered: October's forwarded copy stops nothing
    // (ADR 20261016, security review N1; l8 review B1).
    await keepOnlyNewestBookkeeperStop(db, { shopId, stopToken: november.stopToken });
    expect(await resolveBookkeeperStopToken(db, october.stopToken)).toBeNull();
    expect(await stopBookkeeperByToken(db, { token: october.stopToken, origin: null })).toBeNull();
    expect((await readBookkeeper(db, shopId))?.email).toBe(BOOKS);
    expect(await resolveBookkeeperStopToken(db, november.stopToken)).toEqual({
      shopName: "books-stop-old",
      alreadyStopped: false,
    });
    // Giving a month back keeps every link; the caller withdraws the claim's own
    // when nothing was sent (`withdrawBookkeeperClaimStop`).
    const december = await claim(db, shopId, "2026-12");
    if (!december) throw new Error("no claim");
    await releaseBookkeeperMonth(db, {
      shopId,
      month: "2026-12",
      email: BOOKS,
      claimedUnder: december.claimedUnder,
      previous: "2026-11",
    });
    expect(await resolveBookkeeperStopToken(db, november.stopToken)).not.toBeNull();
    expect(await resolveBookkeeperStopToken(db, december.stopToken)).not.toBeNull();
    // A new address withdraws the links: the old bookkeeper cannot stop the new one.
    await set(db, shopId, "new@example.com");
    for (const link of [november, december]) {
      expect(await resolveBookkeeperStopToken(db, link.stopToken)).toBeNull();
      expect(await stopBookkeeperByToken(db, { token: link.stopToken, origin: null })).toBeNull();
    }
    expect((await readBookkeeper(db, shopId))?.email).toBe("new@example.com");
  });

  it("works once: after a stop and the same address confirmed again, no old link stops it", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-stop-again");
    await confirmed(db, shopId);
    const october = await claim(db, shopId, "2026-10");
    const november = await claim(db, shopId, "2026-11");
    if (!october || !november) throw new Error("no claim");
    await stopBookkeeperByToken(db, { token: november.stopToken, now: OCT_20, origin: null });
    expect(await readBookkeeper(db, shopId)).toBeNull();
    await confirmed(db, shopId, BOOKS, new Date("2026-10-21T15:00:00Z"));

    expect(
      await stopBookkeeperByToken(db, { token: november.stopToken, now: OCT_20, origin: null }),
    ).toEqual({ shopName: "books-stop-again", alreadyStopped: true });
    // The other unspent link was withdrawn with the stop.
    expect(
      await stopBookkeeperByToken(db, { token: october.stopToken, now: OCT_20, origin: null }),
    ).toBeNull();
    expect((await readBookkeeper(db, shopId))?.email).toBe(BOOKS);
  });

  it("is never a shore-alert stop, and a shore-alert stop never stops the bookkeeper", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-cross");
    await confirmed(db, shopId);
    const shore = await issueShoreAlertStopToken(db, { shopId, email: BOOKS });
    expect(await resolveBookkeeperStopToken(db, shore)).toBeNull();
    expect(await stopBookkeeperByToken(db, { token: shore, origin: null })).toBeNull();
    expect((await readBookkeeper(db, shopId))?.email).toBe(BOOKS);
  });
});

describe("who hears about the address (second-pass N5)", () => {
  it("is every owner with a login while there is one", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-owners");
    const owner = await staffer(db, shopId, {
      name: "Olga",
      email: "olga@shop.example",
      role: "owner",
    });
    await staffer(db, shopId, { name: "Mia", email: "mia@shop.example", role: "manager" });
    expect(await bookkeeperNoticeRecipients(db, { shopId, actorPersonId: owner })).toEqual([
      expect.objectContaining({ personId: owner, email: "olga@shop.example" }),
    ]);
  });

  it("falls back to the managers other than the actor when no owner can sign in", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-managers");
    await staffer(db, shopId, {
      name: "Olga",
      email: "olga@shop.example",
      role: "owner",
      status: "disabled",
    });
    const mia = await staffer(db, shopId, {
      name: "Mia",
      email: "mia@shop.example",
      role: "manager",
    });
    const ned = await staffer(db, shopId, {
      name: "Ned",
      email: "ned@shop.example",
      role: "manager",
    });
    expect(await bookkeeperNoticeRecipients(db, { shopId, actorPersonId: mia })).toEqual([
      expect.objectContaining({ personId: ned, email: "ned@shop.example" }),
    ]);
  });

  it("falls back to the shop's confirmed contact address when no one else is left", async () => {
    const db = await unseededTestDb();
    const shopId = await shopRow(db, "books-desk", {
      contactEmail: "desk@shop.example",
      contactEmailConfirmedAt: OCT_20,
    });
    const mia = await staffer(db, shopId, {
      name: "Mia",
      email: "mia@shop.example",
      role: "manager",
    });
    expect(await bookkeeperNoticeRecipients(db, { shopId, actorPersonId: mia })).toEqual([
      { personId: null, fullName: null, email: "desk@shop.example", locale: null },
    ]);
    // Unconfirmed is still the shop's own address.
    await db.update(shops).set({ contactEmailConfirmedAt: null }).where(eq(shops.id, shopId));
    expect(await bookkeeperNoticeRecipients(db, { shopId, actorPersonId: mia })).toEqual([
      { personId: null, fullName: null, email: "desk@shop.example", locale: null },
    ]);
  });
});
