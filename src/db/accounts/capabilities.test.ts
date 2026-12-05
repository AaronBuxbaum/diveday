import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askAnytime } from "@/db/bookings/interests";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { findOrCreatePerson } from "@/db/people/people";
import { capabilities, people, personRoles, shops, userAccounts } from "@/db/schema";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { anonymizeDiver } from "@/features/records/anonymize";
import { recordSetupRequest } from "@/features/reports/funnel";
import { hashBearerToken } from "@/lib/accounts/bearer-tokens";
import {
  CAPABILITY_POLICY,
  CAPABILITY_PURPOSES,
  type CapabilityPurpose,
  capabilityExpiry,
  personPurposesThatMerge,
} from "@/lib/accounts/capabilities";
import { fileScopedShopContext } from "@/test/db";
import {
  issueCapability,
  mintCapability,
  openCapability,
  openCapabilityAmong,
  spendCapability,
  touchCapability,
  verifyCapability,
  withdrawUnspentCapabilities,
} from "./capabilities";

/**
 * Issue #2710, security-sensitive (bearer tokens): one table, one verify, the
 * purpose in its predicate. The rows below are adversarial on purpose: a token
 * never crosses purposes, the table refuses a row naming the wrong subject, and
 * the database never holds a usable token.
 */
const ctx = fileScopedShopContext();

async function subjects() {
  const { db, shop } = ctx;
  const { person } = await findOrCreatePerson(db, {
    shopId: shop.id,
    fullName: "Nora Quinn",
    email: "nora-capability@example.com",
    origin: "counter",
  });
  const joined = await askAnytime(db, {
    shopId: shop.id,
    fullName: "Ines Mora",
    email: "ines-capability@example.com",
  } as never);
  const [account] = await db
    .select({ id: userAccounts.id })
    .from(userAccounts)
    .where(eq(userAccounts.email, DEV_STAFF_LOGINS.owner.email))
    .limit(1);
  if (!account) throw new Error("seeded owner account missing");
  const request = await recordSetupRequest(db, {
    shopName: "Capability Divers",
    region: "Key Largo",
    runsBoat: true,
    currentSystem: "paper",
    contactName: "Ana Ruiz",
    email: `ana-capability-${crypto.randomUUID().slice(0, 8)}@example.com`,
    phone: null,
    source: "pricing",
    locale: "en-US",
  });
  const release = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id });
  if (!release.ok) throw new Error("release missing");
  return {
    personId: person.id,
    interestId: joined.interestId,
    userAccountId: account.id,
    setupRequestId: request.id,
    waiverRecordId: release.recordId,
  };
}

type Subjects = Awaited<ReturnType<typeof subjects>>;

/** The shop a purpose's rows carry: this file's shop, or none for a platform purpose. */
function shopFor(purpose: CapabilityPurpose): string | null {
  return CAPABILITY_POLICY[purpose].scope === "platform" ? null : ctx.shop.id;
}

const ADDRESS = "books@example.com";

function subjectFor(purpose: CapabilityPurpose, ids: Subjects): string {
  switch (CAPABILITY_POLICY[purpose].subject) {
    case "interest":
      return ids.interestId;
    case "person":
      return ids.personId;
    case "shop_address":
      return ADDRESS;
    case "user_account":
      return ids.userAccountId;
    case "setup_request":
      return ids.setupRequestId;
    case "waiver_record":
      return ids.waiverRecordId;
  }
}

describe("issueCapability and verifyCapability", () => {
  it.each(CAPABILITY_PURPOSES)(
    "%s: verifies under its own purpose and no other",
    async (purpose) => {
      const { db } = ctx;
      const ids = await subjects();
      const subjectId = subjectFor(purpose, ids);
      const token = await issueCapability(db, {
        purpose,
        shopId: shopFor(purpose),
        subjectId,
      });

      expect(await verifyCapability(db, { purpose, token })).toMatchObject({
        shopId: shopFor(purpose),
        subjectId,
      });
      for (const other of CAPABILITY_PURPOSES.filter((p) => p !== purpose)) {
        expect(await verifyCapability(db, { purpose: other, token })).toBeNull();
      }
    },
  );

  it.each(CAPABILITY_PURPOSES)(
    "%s: writes the policy's subject column and only that",
    async (purpose) => {
      const { db } = ctx;
      const ids = await subjects();
      const token = await issueCapability(db, {
        purpose,
        shopId: shopFor(purpose),
        subjectId: subjectFor(purpose, ids),
      });
      const [row] = await db
        .select()
        .from(capabilities)
        .where(eq(capabilities.tokenHash, hashBearerToken(token)));
      const none = {
        interestId: null,
        personId: null,
        sentTo: null,
        userAccountId: null,
        setupRequestId: null,
        waiverRecordId: null,
      };
      const expected = {
        interest: { ...none, interestId: ids.interestId },
        person: { ...none, personId: ids.personId },
        shop_address: { ...none, sentTo: ADDRESS },
        user_account: { ...none, userAccountId: ids.userAccountId },
        setup_request: { ...none, setupRequestId: ids.setupRequestId },
        waiver_record: { ...none, waiverRecordId: ids.waiverRecordId },
      }[CAPABILITY_POLICY[purpose].subject];
      expect(row).toMatchObject({ ...expected, shopId: shopFor(purpose), usedAt: null });
    },
  );

  it("stores only the digest: the token itself, or its digest presented as a token, verifies nothing", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const token = await issueCapability(db, {
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    const rows = await db.select({ tokenHash: capabilities.tokenHash }).from(capabilities);
    expect(rows.map((r) => r.tokenHash)).not.toContain(token);
    const stored = hashBearerToken(token);
    expect(
      await verifyCapability(db, { purpose: "courtesy_email_unsubscribe", token: stored }),
    ).toBeNull();
  });

  it("refuses an unknown token, an empty one and a near miss", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const token = await issueCapability(db, {
      purpose: "interest_unsubscribe",
      shopId: shop.id,
      subjectId: ids.interestId,
    });
    for (const guess of ["", "not-a-token", `${token}x`, token.slice(0, -1)]) {
      expect(
        await verifyCapability(db, { purpose: "interest_unsubscribe", token: guess }),
      ).toBeNull();
    }
  });

  it("mints a new link on every call and keeps the earlier one working", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const input = {
      purpose: "courtesy_email_unsubscribe" as const,
      shopId: shop.id,
      subjectId: ids.personId,
    };
    const first = await issueCapability(db, input);
    const second = await issueCapability(db, input);
    expect(second).not.toBe(first);
    expect(await verifyCapability(db, { purpose: input.purpose, token: first })).not.toBeNull();
    expect(await verifyCapability(db, { purpose: input.purpose, token: second })).not.toBeNull();
  });
});

describe("spendCapability", () => {
  it("spends a link once: the second use finds nothing", async () => {
    const { db, shop } = ctx;
    const token = await issueCapability(db, {
      purpose: "shore_alert_stop",
      shopId: shop.id,
      subjectId: "Shore@Example.com",
    });
    const at = new Date("2026-10-15T12:00:00Z");
    expect(
      await spendCapability(db, { purpose: "shore_alert_stop", token, now: at }),
    ).toMatchObject({ shopId: shop.id, subjectId: "shore@example.com", usedAt: at });
    expect(await spendCapability(db, { purpose: "shore_alert_stop", token, now: at })).toBeNull();
    // A spent link still verifies, and says when it was spent.
    expect(await verifyCapability(db, { purpose: "shore_alert_stop", token })).toMatchObject({
      usedAt: at,
    });
  });

  it("refuses to spend a purpose that is not spent by a use", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const token = await issueCapability(db, {
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    await expect(
      spendCapability(db, { purpose: "courtesy_email_unsubscribe", token }),
    ).rejects.toThrow(/not spent/);
  });
});

/**
 * **The first expiring purpose**: the shore contact's confirm
 * link. Adversarial: an expired, superseded or spent link opens nothing and
 * cannot be spent, and the table refuses a deadline on the wrong purpose.
 */
describe("a purpose that expires and supersedes", () => {
  const purpose = "shore_alert_confirm" as const;
  const at = new Date("2026-10-15T12:00:00Z");
  const later = new Date(at.getTime() + CAPABILITY_POLICY.shore_alert_confirm.ttlMs);

  it("sets the deadline from the policy's ttl, and none on a purpose that never expires", async () => {
    const { db, shop } = ctx;
    const minted = await mintCapability(db, {
      purpose,
      shopId: shop.id,
      subjectId: ADDRESS,
      now: at,
    });
    expect(minted.expiresAt).toEqual(later);
    const stop = await mintCapability(db, {
      purpose: "shore_alert_stop",
      shopId: shop.id,
      subjectId: ADDRESS,
      now: at,
    });
    expect(stop.expiresAt).toBeNull();
    expect(capabilityExpiry("shore_alert_stop", at)).toBeNull();
    expect(capabilityExpiry(purpose, at)).toEqual(later);
  });

  it("opens and spends before its deadline, and neither at or after it", async () => {
    const { db, shop } = ctx;
    const token = await issueCapability(db, {
      purpose,
      shopId: shop.id,
      subjectId: ADDRESS,
      now: at,
    });
    expect(await openCapability(db, { purpose, token, now: at })).toMatchObject({
      subjectId: ADDRESS,
      expiresAt: later,
    });
    expect(await openCapability(db, { purpose, token, now: later })).toBeNull();
    expect(await spendCapability(db, { purpose, token, now: later })).toBeNull();
    // Still known, so the page can say the link is no longer available.
    expect(await verifyCapability(db, { purpose, token })).toMatchObject({ usedAt: null });
    expect(await spendCapability(db, { purpose, token, now: at })).toMatchObject({ usedAt: at });
    expect(await openCapability(db, { purpose, token, now: at })).toBeNull();
  });

  it("a fresh mint revokes the outstanding one, in this shop only", async () => {
    const { db, shop } = ctx;
    const [other] = await db
      .insert(shops)
      .values({
        name: "Other Shop",
        slug: `other-${crypto.randomUUID().slice(0, 8)}`,
        timezone: "UTC",
      })
      .returning({ id: shops.id });
    if (!other) throw new Error("second shop missing");
    const input = { purpose, subjectId: ADDRESS, now: at };
    const elsewhere = await issueCapability(db, { ...input, shopId: other.id });
    const first = await issueCapability(db, { ...input, shopId: shop.id });
    const second = await issueCapability(db, { ...input, shopId: shop.id });

    expect(await openCapability(db, { purpose, token: first, now: at })).toBeNull();
    expect(await spendCapability(db, { purpose, token: first, now: at })).toBeNull();
    expect(await verifyCapability(db, { purpose, token: first })).toMatchObject({
      revokedAt: at,
    });
    expect(await openCapability(db, { purpose, token: second, now: at })).not.toBeNull();
    expect(await openCapability(db, { purpose, token: elsewhere, now: at })).not.toBeNull();
  });

  it("the table refuses an expiring purpose with no deadline, and a deadline on any other", async () => {
    const { db, shop } = ctx;
    await expect(
      db.insert(capabilities).values({
        purpose,
        shopId: shop.id,
        sentTo: ADDRESS,
        tokenHash: hashBearerToken("no-deadline"),
      }),
    ).rejects.toThrow();
    await expect(
      db.insert(capabilities).values({
        purpose: "bookkeeper_stop",
        shopId: shop.id,
        sentTo: ADDRESS,
        tokenHash: hashBearerToken("stray-deadline"),
        expiresAt: later,
      }),
    ).rejects.toThrow();
  });
});

describe("capabilities_subject_by_purpose", () => {
  it("refuses a row naming the other purpose's subject, both subjects, or none", async () => {
    const { db } = ctx;
    const ids = await subjects();
    const none = {
      personId: null,
      interestId: null,
      sentTo: null,
      userAccountId: null,
      setupRequestId: null,
      waiverRecordId: null,
    };
    const bad: {
      purpose: CapabilityPurpose;
      personId: string | null;
      interestId: string | null;
      sentTo: string | null;
      userAccountId?: string | null;
      setupRequestId?: string | null;
      waiverRecordId?: string | null;
      usedAt?: Date;
    }[] = [
      { purpose: "interest_unsubscribe", ...none, personId: ids.personId },
      {
        purpose: "interest_unsubscribe",
        ...none,
        personId: ids.personId,
        interestId: ids.interestId,
      },
      { purpose: "interest_unsubscribe", ...none },
      { purpose: "interest_unsubscribe", ...none, interestId: ids.interestId, sentTo: ADDRESS },
      { purpose: "courtesy_email_unsubscribe", ...none, interestId: ids.interestId },
      {
        purpose: "courtesy_email_unsubscribe",
        ...none,
        personId: ids.personId,
        interestId: ids.interestId,
      },
      { purpose: "courtesy_email_unsubscribe", ...none },
      { purpose: "courtesy_email_unsubscribe", ...none, personId: ids.personId, sentTo: ADDRESS },
      { purpose: "shore_alert_stop", ...none },
      { purpose: "shore_alert_stop", ...none, personId: ids.personId },
      { purpose: "shore_alert_stop", ...none, sentTo: ADDRESS, personId: ids.personId },
      // The address is stored lower-cased, the handle an erasure sweeps by.
      { purpose: "shore_alert_stop", ...none, sentTo: "Books@Example.com" },
      // An account token names its account and nothing else.
      {
        purpose: "password_reset",
        ...none,
        userAccountId: ids.userAccountId,
        personId: ids.personId,
      },
      { purpose: "courtesy_email_unsubscribe", ...none, userAccountId: ids.userAccountId },
      // A setup link names its request and nothing else.
      { purpose: "shop_setup", ...none },
      {
        purpose: "shop_setup",
        ...none,
        setupRequestId: ids.setupRequestId,
        personId: ids.personId,
      },
      { purpose: "password_reset", ...none, setupRequestId: ids.setupRequestId },
      // A counter link names its release and nothing else, and no other
      // purpose names a release.
      { purpose: "waiver_link", ...none },
      { purpose: "waiver_link", ...none, personId: ids.personId },
      {
        purpose: "waiver_link",
        ...none,
        waiverRecordId: ids.waiverRecordId,
        personId: ids.personId,
      },
      {
        purpose: "courtesy_email_unsubscribe",
        ...none,
        personId: ids.personId,
        waiverRecordId: ids.waiverRecordId,
      },
      // Only a purpose a use spends is ever marked used.
      {
        purpose: "courtesy_email_unsubscribe",
        ...none,
        personId: ids.personId,
        usedAt: new Date("2026-10-15T12:00:00Z"),
      },
    ];
    for (const [index, row] of bad.entries()) {
      await expect(
        db.transaction(async (tx) => {
          await tx.insert(capabilities).values({
            ...row,
            shopId: shopFor(row.purpose),
            tokenHash: `bad-subject-${index}`,
            expiresAt: capabilityExpiry(row.purpose, new Date("2026-10-15T12:00:00Z")),
          });
        }),
      ).rejects.toThrow();
    }
  });
});

/**
 * `shop_id` is null exactly on a platform purpose (ADR
 * 20261105-capabilities-shop-id-nullable): the table refuses an account token
 * that names a shop and a shop's link that names none, and the mint refuses
 * the caller's mistake before the table has to.
 */
describe("capabilities_scope_by_purpose", () => {
  const at = new Date("2026-10-15T12:00:00Z");

  it("refuses a platform purpose with a shop, and a shop purpose without one", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const rows = [
      {
        purpose: "password_reset" as const,
        shopId: shop.id,
        userAccountId: ids.userAccountId,
        expiresAt: capabilityExpiry("password_reset", at),
      },
      { purpose: "courtesy_email_unsubscribe" as const, shopId: null, personId: ids.personId },
      { purpose: "shore_alert_stop" as const, shopId: null, sentTo: ADDRESS },
    ];
    for (const [index, row] of rows.entries()) {
      await expect(
        db.transaction(async (tx) => {
          await tx.insert(capabilities).values({ ...row, tokenHash: `bad-scope-${index}` });
        }),
      ).rejects.toThrow();
    }
  });

  it("the mint refuses the wrong shop for the purpose's scope", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    await expect(
      mintCapability(db, {
        purpose: "invite",
        shopId: shop.id as never,
        subjectId: ids.userAccountId,
      }),
    ).rejects.toThrow(/platform/);
    await expect(
      mintCapability(db, {
        purpose: "courtesy_email_unsubscribe",
        shopId: null as never,
        subjectId: ids.personId,
      }),
    ).rejects.toThrow(/shop/);
  });

  it("supersedes an account token per account, not per purpose across accounts", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const [person] = await db
      .insert(people)
      .values({ shopId: shop.id, fullName: "Second Login", email: "second-login@example.com" })
      .returning({ id: people.id });
    if (!person) throw new Error("fixture insert failed");
    const [other] = await db
      .insert(userAccounts)
      .values({
        personId: person.id,
        email: "second-login@example.com",
        hashedPassword: "x",
        status: "active",
      })
      .returning({ id: userAccounts.id });
    if (!other) throw new Error("fixture insert failed");
    const input = { purpose: "password_reset" as const, shopId: null, now: at };
    const mine = await issueCapability(db, { ...input, subjectId: ids.userAccountId });
    const theirs = await issueCapability(db, { ...input, subjectId: other.id });
    const mineAgain = await issueCapability(db, { ...input, subjectId: ids.userAccountId });

    expect(
      await openCapability(db, { purpose: "password_reset", token: mine, now: at }),
    ).toBeNull();
    expect(
      await openCapability(db, { purpose: "password_reset", token: theirs, now: at }),
    ).toMatchObject({ shopId: null, subjectId: other.id });
    expect(
      await openCapability(db, { purpose: "password_reset", token: mineAgain, now: at }),
    ).toMatchObject({ shopId: null, subjectId: ids.userAccountId });
  });

  it("holds one live token per account and purpose even past the mint", async () => {
    const { db } = ctx;
    const ids = await subjects();
    const live = {
      purpose: "invite" as const,
      userAccountId: ids.userAccountId,
      expiresAt: capabilityExpiry("invite", at),
    };
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(capabilities).values([
          { ...live, tokenHash: "live-one" },
          { ...live, tokenHash: "live-two" },
        ]);
      }),
    ).rejects.toThrow();
  });
});

async function owner() {
  const { db, shop } = ctx;
  const [row] = await db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  if (!row) throw new Error("expected the seeded owner");
  return row.id;
}

describe("a capability and the person it opens", () => {
  /**
   * `person-columns.ts` moves `capabilities.person_id` to the survivor of a
   * merge for every purpose. That is right for an unsubscribe link and would be
   * wrong for one that grants authority (an account token), so a new person
   * purpose has to come through here and decide.
   */
  it("moves only purposes whose authority may follow a merged person", () => {
    const personPurposes = CAPABILITY_PURPOSES.filter(
      (purpose) => CAPABILITY_POLICY[purpose].subject === "person",
    );
    // Both only stop mail. The Monday email's link names a staffer, and a
    // merge of a staff record is refused before anything moves.
    expect(personPurposesThatMerge("follows")).toEqual([
      "courtesy_email_unsubscribe",
      "weekly_digest_unsubscribe",
    ]);
    // A calendar feed is a staff credential: it refuses the merge instead
    // (ADR 20261105-capabilities-shop-id-nullable). Every person purpose says
    // which it is.
    expect(personPurposesThatMerge("refuse")).toEqual([
      "calendar_assignments",
      "calendar_shop_trips",
      "dock_board",
    ]);
    // A diver's own sign-in stays on the merged-away record, which opens
    // nothing (ADR 20261125-diver-sign-in): the diver signs in again.
    expect(personPurposesThatMerge("ends")).toEqual(["diver_sign_in", "diver_session"]);
    expect(
      [
        ...personPurposesThatMerge("follows"),
        ...personPurposesThatMerge("refuse"),
        ...personPurposesThatMerge("ends"),
      ].sort(),
    ).toEqual([...personPurposes].sort());
  });

  it("a staff calendar feed on either record refuses the merge, and stays on its own record", async () => {
    const { db, shop } = ctx;
    const [source, survivor] = await db
      .insert(people)
      .values([
        { shopId: shop.id, fullName: "Rita Feed", email: "rita-old@example.com" },
        { shopId: shop.id, fullName: "Rita Feed", email: "rita-new@example.com" },
      ])
      .returning();
    if (!source || !survivor) throw new Error("fixture insert failed");
    await db.insert(personRoles).values([
      { personId: source.id, role: "diver" },
      { personId: survivor.id, role: "diver" },
    ]);
    const token = await issueCapability(db, {
      purpose: "calendar_assignments",
      shopId: shop.id,
      subjectId: source.id,
    });
    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: await owner(),
    });
    expect(merged).toMatchObject({ ok: false, reason: "staff_record" });
    expect(await verifyCapability(db, { purpose: "calendar_assignments", token })).toMatchObject({
      subjectId: source.id,
    });
  });

  it("follows a merge: the link mailed to the merged-away record opts the kept one out", async () => {
    const { db, shop } = ctx;
    const [source, survivor] = await db
      .insert(people)
      .values([
        { shopId: shop.id, fullName: "Tomas Ruiz", email: "tomas-old@example.com" },
        { shopId: shop.id, fullName: "Tomas Ruiz", email: "tomas-new@example.com" },
      ])
      .returning();
    if (!source || !survivor) throw new Error("fixture insert failed");
    await db.insert(personRoles).values([
      { personId: source.id, role: "diver" },
      { personId: survivor.id, role: "diver" },
    ]);
    const token = await issueCapability(db, {
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      subjectId: source.id,
    });
    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: await owner(),
    });
    expect(merged.ok).toBe(true);
    expect(
      await verifyCapability(db, { purpose: "courtesy_email_unsubscribe", token }),
    ).toMatchObject({ shopId: shop.id, subjectId: survivor.id });
  });

  it("goes with the person on erasure, even a row whose shop has drifted", async () => {
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-capability-erasure", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("second shop insert failed");
    const { personId } = await subjects();
    await db.insert(personRoles).values({ personId, role: "diver" }).onConflictDoNothing();
    const token = await issueCapability(db, {
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      subjectId: personId,
    });
    await db
      .update(capabilities)
      .set({ shopId: otherShop.id })
      .where(eq(capabilities.tokenHash, hashBearerToken(token)));

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId,
      actorPersonId: await owner(),
    });
    expect(erased.ok).toBe(true);
    expect(await db.select().from(capabilities).where(eq(capabilities.personId, personId))).toEqual(
      [],
    );
  });
});

/**
 * **A reusable purpose** (the staff calendar feeds, ADR
 * 20261105-capabilities-shop-id-nullable). Adversarial: it opens until revoked
 * and never by another purpose's token, a use never spends it, a fresh mint
 * revokes only that person's live one of that purpose, and only it may carry
 * `last_accessed_at`.
 */
describe("a reusable purpose", () => {
  const at = new Date("2026-10-15T12:00:00Z");

  it("opens on every use until revoked, and is never spent", async () => {
    const { db, shop } = ctx;
    const { personId } = await subjects();
    const purpose = "calendar_shop_trips" as const;
    const token = await issueCapability(db, { purpose, shopId: shop.id, subjectId: personId });
    for (let i = 0; i < 3; i += 1) {
      expect(await openCapability(db, { purpose, token, now: at })).toMatchObject({
        subjectId: personId,
        usedAt: null,
        expiresAt: null,
      });
    }
    await expect(spendCapability(db, { purpose, token })).rejects.toThrow(/not spent/);
    await db
      .update(capabilities)
      .set({ revokedAt: at })
      .where(eq(capabilities.tokenHash, hashBearerToken(token)));
    expect(await openCapability(db, { purpose, token, now: at })).toBeNull();
    expect(
      await openCapabilityAmong(db, {
        purposes: ["calendar_assignments", "calendar_shop_trips"],
        token,
        now: at,
      }),
    ).toBeNull();
  });

  it("names its purpose when opened among several, and no other purpose's token opens it", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const purposes = ["calendar_assignments", "calendar_shop_trips"] as const;
    const feed = await issueCapability(db, {
      purpose: "calendar_assignments",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    expect(await openCapabilityAmong(db, { purposes, token: feed, now: at })).toMatchObject({
      purpose: "calendar_assignments",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    const courtesy = await issueCapability(db, {
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    const reset = await issueCapability(db, {
      purpose: "password_reset",
      shopId: null,
      subjectId: ids.userAccountId,
    });
    for (const token of [courtesy, reset]) {
      expect(await openCapabilityAmong(db, { purposes, token, now: at })).toBeNull();
    }
    expect(
      await verifyCapability(db, { purpose: "courtesy_email_unsubscribe", token: feed }),
    ).toBeNull();
  });

  it("supersedes per person and purpose: another person's feed and the other scope stay live", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const [other] = await db
      .insert(people)
      .values({ shopId: shop.id, fullName: "Other Feed", email: "other-feed@example.com" })
      .returning({ id: people.id });
    if (!other) throw new Error("fixture insert failed");
    const mint = (purpose: "calendar_assignments" | "calendar_shop_trips", subjectId: string) =>
      issueCapability(db, { purpose, shopId: shop.id, subjectId, now: at });
    const mine = await mint("calendar_assignments", ids.personId);
    const myShopWide = await mint("calendar_shop_trips", ids.personId);
    const theirs = await mint("calendar_assignments", other.id);
    const mineAgain = await mint("calendar_assignments", ids.personId);

    const open = (purpose: "calendar_assignments" | "calendar_shop_trips", token: string) =>
      openCapability(db, { purpose, token, now: at });
    expect(await open("calendar_assignments", mine)).toBeNull();
    expect(await open("calendar_assignments", mineAgain)).not.toBeNull();
    expect(await open("calendar_shop_trips", myShopWide)).not.toBeNull();
    expect(await open("calendar_assignments", theirs)).not.toBeNull();
  });

  it("the table refuses a feed row that does not say it is one live per person, and the flag on any other purpose", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const rows = [
      { purpose: "calendar_assignments" as const, oneLive: false },
      { purpose: "courtesy_email_unsubscribe" as const, oneLive: true },
    ];
    for (const [index, row] of rows.entries()) {
      await expect(
        db.transaction(async (tx) => {
          await tx.insert(capabilities).values({
            ...row,
            shopId: shop.id,
            personId: ids.personId,
            tokenHash: `bad-one-live-${index}`,
          });
        }),
      ).rejects.toThrow();
    }
  });

  it("stamps its last use, and the table refuses the stamp on any other purpose", async () => {
    const { db, shop } = ctx;
    const ids = await subjects();
    const minted = await mintCapability(db, {
      purpose: "calendar_assignments",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    await touchCapability(db, { id: minted.id, now: at });
    const [row] = await db.select().from(capabilities).where(eq(capabilities.id, minted.id));
    expect(row?.lastAccessedAt).toEqual(at);

    const courtesy = await mintCapability(db, {
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      subjectId: ids.personId,
    });
    await touchCapability(db, { id: courtesy.id, now: at });
    const [untouched] = await db
      .select()
      .from(capabilities)
      .where(eq(capabilities.id, courtesy.id));
    expect(untouched?.lastAccessedAt).toBeNull();
    await expect(
      db.transaction(async (tx) => {
        await tx
          .update(capabilities)
          .set({ lastAccessedAt: at })
          .where(eq(capabilities.id, courtesy.id));
      }),
    ).rejects.toThrow();
  });
});

/**
 * **An empty name withdraws nothing** (security review of rda-3950, N2): an
 * `only` or `except` of "" read as absent, so the call withdrew every unspent
 * link of the purpose at the shop. It is refused instead.
 */
describe("withdrawUnspentCapabilities", () => {
  it("refuses an empty only or except, and withdraws nothing", async () => {
    const { db, shop } = ctx;
    const token = await issueCapability(db, {
      purpose: "bookkeeper_stop",
      shopId: shop.id,
      subjectId: ADDRESS,
    });
    for (const named of [{ only: "" }, { except: "" }]) {
      await expect(
        withdrawUnspentCapabilities(db, { purpose: "bookkeeper_stop", shopId: shop.id, ...named }),
      ).rejects.toThrow();
    }
    expect(await verifyCapability(db, { purpose: "bookkeeper_stop", token })).not.toBeNull();
  });
});

describe("the e2e fleet's links", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("a dock board link is the same sequence every run, and each link differs from the last", async () => {
    const { db, shop } = ctx;
    const { person } = await findOrCreatePerson(db, {
      shopId: shop.id,
      fullName: "Dock Owner",
      email: "dock-owner-capability@example.com",
      origin: "counter",
    });
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("DIVEDAY_E2E", "1");
    const first = await mintCapability(db, {
      purpose: "dock_board",
      shopId: shop.id,
      subjectId: person.id,
    });
    const second = await mintCapability(db, {
      purpose: "dock_board",
      shopId: shop.id,
      subjectId: person.id,
    });
    expect(first.token).not.toBe(second.token);
    expect(
      await verifyCapability(db, { purpose: "dock_board", token: second.token }),
    ).not.toBeNull();
    vi.stubEnv("DIVEDAY_E2E", "");
    const real = await mintCapability(db, {
      purpose: "dock_board",
      shopId: shop.id,
      subjectId: person.id,
    });
    expect(real.token).toMatch(/^[\w-]{43}$/);
    expect([first.token, second.token]).not.toContain(real.token);
  });
});
