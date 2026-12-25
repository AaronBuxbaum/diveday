import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { askAnytime, issueInterestUnsubscribeToken } from "@/db/bookings/interest-anytime";
import { issuePersonCourtesyEmailUnsubscribeToken } from "@/db/messages/courtesy-email";
import { findOrCreatePerson } from "@/db/people/people";
import { interests, peopleWithRemoved, shops, userAccounts } from "@/db/schema/index";
import { setShopShoreAlertContact } from "@/db/shop-setup/shops";
import { listStaff } from "@/db/trips/trips";
import { claimBookkeeperMonth, setBookkeeper } from "@/features/money/bookkeeper/store";
import { issueWeeklyDigestUnsubscribeToken } from "@/features/reports/weekly-digest/store";
import { issueShoreAlertStopToken } from "@/features/safety/shore-alert-tokens";
import { createBearerToken, hashBearerToken } from "@/lib/accounts/bearer-tokens";
import { toEmail } from "@/lib/people/email";
import { fileScopedShopContext } from "@/test/db";
import { resolveUnsubscribeToken, unsubscribeByToken } from "./unsubscribe";

/**
 * Security-sensitive (bearer tokens): one resolver for the five
 * kinds of unsubscribe link. A real database, a rolled-back transaction per
 * test. The adversarial rows are the point: a token names one kind and only
 * that kind's state moves; a guess, a stored hash or a spent link moves nothing.
 */
const ctx = fileScopedShopContext();
const at = new Date("2026-10-15T12:00:00.000Z");
const SHORE = "shore@example.com";
const BOOKS = "books@example.com";

async function fixture() {
  const { db, shop } = ctx;
  const { person } = await findOrCreatePerson(db, {
    shopId: shop.id,
    fullName: "Nora Quinn",
    email: toEmail("nora-unsub@example.com"),
    origin: "counter",
  });
  const joined = await askAnytime(db, {
    shopId: shop.id,
    fullName: "Ines Mora",
    email: "ines-unsub@example.com",
  });
  const interestToken = await issueInterestUnsubscribeToken(db, {
    shopId: shop.id,
    interestId: joined.interestId,
  });
  const courtesyToken = await issuePersonCourtesyEmailUnsubscribeToken(db, {
    shopId: shop.id,
    personId: person.id,
  });

  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("fixture staff missing");
  const digestToken = await issueWeeklyDigestUnsubscribeToken(db, {
    shopId: shop.id,
    personId: staff.person.id,
  });
  await db
    .update(userAccounts)
    .set({ weeklyDigest: true })
    .where(eq(userAccounts.personId, staff.person.id));

  await setShopShoreAlertContact(db, shop.id, {
    email: toEmail(SHORE),
    consentAt: at,
    consentByPersonId: staff.person.id,
    confirmedAt: at,
  });
  const shoreToken = await issueShoreAlertStopToken(db, { shopId: shop.id, email: SHORE });

  await db
    .update(shops)
    .set({
      bookkeeperEmail: BOOKS,
      bookkeeperEmailSetAt: at,
      bookkeeperEmailSetByPersonId: staff.person.id,
      bookkeeperConfirmedAt: at,
    })
    .where(eq(shops.id, shop.id));
  const claimed = await claimBookkeeperMonth(db, {
    shopId: shop.id,
    email: BOOKS,
    setByPersonId: staff.person.id,
    month: "2026-10",
  });
  if (!claimed) throw new Error("fixture bookkeeper claim missing");
  const bookkeeperToken = claimed.stopToken;

  /** Every piece of state any of the five kinds can move. */
  async function state() {
    const [interest] = await db
      .select({ closedAt: interests.closedAt })
      .from(interests)
      .where(eq(interests.id, joined.interestId));
    const [courtesy] = await db
      .select({ at: peopleWithRemoved.courtesyEmailOptOutAt })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    const [digest] = await db
      .select({ on: userAccounts.weeklyDigest })
      .from(userAccounts)
      .where(eq(userAccounts.personId, staff.person.id));
    const [row] = await db
      .select({ shore: shops.shoreAlertEmail, books: shops.bookkeeperEmail })
      .from(shops)
      .where(eq(shops.id, shop.id));
    return {
      interestClosed: interest?.closedAt != null,
      courtesyOptedOut: courtesy?.at != null,
      digestOn: digest?.on,
      shore: row?.shore ?? null,
      books: row?.books ?? null,
    };
  }

  return {
    db,
    shop,
    state,
    tokens: {
      interest: interestToken,
      courtesy: courtesyToken,
      weeklyDigest: digestToken,
      shoreAlert: shoreToken,
      bookkeeper: bookkeeperToken,
    },
  };
}

const UNTOUCHED = {
  interestClosed: false,
  courtesyOptedOut: false,
  digestOn: true,
  shore: SHORE,
  books: BOOKS,
};

describe("the one unsubscribe resolver", () => {
  it("names the kind of each of the five tokens and says none is done yet", async () => {
    const { db, shop, tokens } = await fixture();
    for (const [kind, token] of Object.entries(tokens)) {
      expect(await resolveUnsubscribeToken(db, token)).toEqual({
        kind,
        shopName: shop.name,
        done: false,
      });
    }
  });

  it("resolving never writes", async () => {
    const { db, tokens, state } = await fixture();
    for (const token of Object.values(tokens)) await resolveUnsubscribeToken(db, token);
    expect(await state()).toEqual(UNTOUCHED);
  });

  it.each([
    ["interest", { interestClosed: true }],
    ["courtesy", { courtesyOptedOut: true }],
    ["weeklyDigest", { digestOn: false }],
    ["shoreAlert", { shore: null }],
    ["bookkeeper", { books: null }],
  ] as const)("applying a %s token moves that kind's state and no other", async (kind, moved) => {
    const { db, tokens, state } = await fixture();

    const result = await unsubscribeByToken(db, { token: tokens[kind], now: at });

    expect(result).toMatchObject({ kind, done: false });
    expect(await state()).toEqual({ ...UNTOUCHED, ...moved });
    expect(await resolveUnsubscribeToken(db, tokens[kind])).toMatchObject({ kind, done: true });
  });

  it("is idempotent: a second apply reads as done and changes nothing more", async () => {
    const { db, tokens, state } = await fixture();
    await unsubscribeByToken(db, { token: tokens.courtesy, now: at });
    const after = await state();

    expect(await unsubscribeByToken(db, { token: tokens.courtesy, now: at })).toMatchObject({
      kind: "courtesy",
      done: true,
    });
    expect(await state()).toEqual(after);
  });

  it("a spent shore-alert link stays done and cannot take a re-added contact off again", async () => {
    const { db, shop, tokens, state } = await fixture();
    await unsubscribeByToken(db, { token: tokens.shoreAlert, now: at });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("fixture staff missing");
    await setShopShoreAlertContact(db, shop.id, {
      email: toEmail(SHORE),
      consentAt: at,
      consentByPersonId: staff.person.id,
      confirmedAt: at,
    });

    expect(await unsubscribeByToken(db, { token: tokens.shoreAlert, now: at })).toMatchObject({
      kind: "shoreAlert",
      done: true,
    });
    expect((await state()).shore).toBe(SHORE);
  });

  describe("adversarial", () => {
    it.each([
      ["empty", ""],
      ["unknown", "not-a-real-token"],
      ["whitespace", "   "],
      ["sql-shaped", "' OR '1'='1"],
      ["a very long guess", "x".repeat(10_000)],
    ])("a %s token resolves to nothing and moves nothing", async (_name, guess) => {
      const { db, state } = await fixture();

      expect(await resolveUnsubscribeToken(db, guess)).toBeNull();
      expect(await unsubscribeByToken(db, { token: guess, now: at })).toBeNull();
      expect(await state()).toEqual(UNTOUCHED);
    });

    it("a stored hash is not a token: presenting any table's hash moves nothing", async () => {
      const { db, tokens, state } = await fixture();
      for (const token of Object.values(tokens)) {
        const hash = hashBearerToken(token);
        expect(await resolveUnsubscribeToken(db, hash)).toBeNull();
        expect(await unsubscribeByToken(db, { token: hash, now: at })).toBeNull();
      }
      expect(await state()).toEqual(UNTOUCHED);
    });

    it("a token altered by case or padding is a different token", async () => {
      const { db, tokens, state } = await fixture();
      for (const token of Object.values(tokens)) {
        for (const altered of [token.toUpperCase(), ` ${token}`, `${token} `, token.slice(1)]) {
          if (altered === token) continue;
          expect(await unsubscribeByToken(db, { token: altered, now: at })).toBeNull();
        }
      }
      expect(await state()).toEqual(UNTOUCHED);
    });

    it("an account-level token of another purpose does not unsubscribe anything", async () => {
      const { db, state } = await fixture();
      // A fresh random capability that no unsubscribe table holds.
      const stranger = createBearerToken();
      expect(await unsubscribeByToken(db, { token: stranger, now: at })).toBeNull();
      expect(await state()).toEqual(UNTOUCHED);
    });

    it("a deleted person's Monday-email link reads as unavailable and leaves the account on", async () => {
      const { db, shop, tokens, state } = await fixture();
      const [staff] = await listStaff(db, shop.id);
      if (!staff) throw new Error("fixture staff missing");
      await db
        .update(peopleWithRemoved)
        .set({ deletedAt: at })
        .where(eq(peopleWithRemoved.id, staff.person.id));

      expect(await resolveUnsubscribeToken(db, tokens.weeklyDigest)).toBeNull();
      expect(await unsubscribeByToken(db, { token: tokens.weeklyDigest, now: at })).toBeNull();
      expect((await state()).digestOn).toBe(true);
    });

    it("a bookkeeper link for an address since replaced is dead and stops nothing", async () => {
      const { db, shop, tokens, state } = await fixture();
      const [staff] = await listStaff(db, shop.id);
      if (!staff) throw new Error("fixture staff missing");
      await setBookkeeper(db, {
        shopId: shop.id,
        timeZone: shop.timezone,
        email: toEmail("new-books@example.com"),
        personId: staff.person.id,
        now: at,
      });

      expect(await resolveUnsubscribeToken(db, tokens.bookkeeper)).toBeNull();
      expect(await unsubscribeByToken(db, { token: tokens.bookkeeper, now: at })).toBeNull();
      expect((await state()).books).toBe("new-books@example.com");
    });
  });
});
