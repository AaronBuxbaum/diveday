import { and, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import {
  issueCapability,
  spendCapability,
  verifyCapability,
  withdrawUnspentCapabilities,
} from "@/db/accounts/capabilities";
import { ownerLogins, roleLogins } from "@/db/accounts/owner-logins";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { recordActivityRow } from "@/db/platform/operations";
import { includingRemoved, peopleWithRemoved, shops } from "@/db/schema/index";
import { createBearerToken, hashBearerToken } from "@/lib/accounts/bearer-tokens";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications/index";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { BOOKKEEPER_CONFIRMATION_TTL_MS, bookkeeperMonthOnSet } from "./rules";

/**
 * `bookkeeper_confirmed_at` is a badge, not a gate: files go from the save. `bookkeeper_sent_month`
 * is the claim the daily pass moves forward before it sends (ADR 20261016-bookkeeper-month-end-email).
 */

export type BookkeeperSetting = {
  email: string;
  setAt: Date;
  setByPersonId: string;
  /** The setter's name as the people row holds it today; null when gone. */
  setByName: string | null;
  confirmedAt: Date | null;
  /** The last month-end files to this address bounced; null otherwise. */
  bouncedAt: Date | null;
};

export async function readBookkeeper(
  db: DbExecutor,
  shopId: string,
): Promise<BookkeeperSetting | null> {
  const [row] = await db
    .select({
      email: shops.bookkeeperEmail,
      setAt: shops.bookkeeperEmailSetAt,
      setByPersonId: shops.bookkeeperEmailSetByPersonId,
      setByName: peopleWithRemoved.fullName,
      confirmedAt: shops.bookkeeperConfirmedAt,
      bouncedAt: shops.bookkeeperBouncedAt,
    })
    .from(shops)
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, shops.bookkeeperEmailSetByPersonId),
        eq(peopleWithRemoved.shopId, shops.id),
      ),
    )
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!row?.email || !row.setAt || !row.setByPersonId) return null;
  return {
    email: row.email,
    setAt: row.setAt,
    setByPersonId: row.setByPersonId,
    setByName: row.setByName,
    confirmedAt: row.confirmedAt,
    bouncedAt: row.bouncedAt,
  };
}

/** `vouched`: the same address saved by someone other than its setter, who now stands behind it. */
export type BookkeeperChange = "set" | "changed" | "cleared" | "vouched" | "resaved" | "none";

/** The stop links are capabilities: whoever clears the address withdraws them too. */
export const BOOKKEEPER_CLEARED = {
  bookkeeperEmail: null,
  bookkeeperEmailSetAt: null,
  bookkeeperEmailSetByPersonId: null,
  bookkeeperSentMonth: null,
  bookkeeperConfirmedAt: null,
  bookkeeperConfirmTokenHash: null,
  bookkeeperConfirmExpiresAt: null,
  bookkeeperBouncedAt: null,
} as const;

/**
 * Under a lock on the shop row so two saves agree on what changed. A new address counts the month
 * already due as sent (`bookkeeperMonthOnSet`); re-saving the same one keeps the claim and the
 * confirmation and takes back a bounce warning.
 */
export async function setBookkeeper(
  db: AppDb,
  input: { shopId: string; timeZone: string; email: string | null; personId: string; now: Date },
): Promise<{ change: BookkeeperChange; confirmed: boolean }> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        email: shops.bookkeeperEmail,
        confirmedAt: shops.bookkeeperConfirmedAt,
        setByPersonId: shops.bookkeeperEmailSetByPersonId,
      })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .for("no key update");
    const none = { change: "none" as const, confirmed: false };
    if (!current) return none;
    if (input.email === null) {
      if (current.email === null) return none;
      await tx.update(shops).set(BOOKKEEPER_CLEARED).where(eq(shops.id, input.shopId));
      await withdrawUnspentCapabilities(tx, { purpose: "bookkeeper_stop", shopId: input.shopId });
      return { change: "cleared" as const, confirmed: false };
    }
    if (current.email === input.email) {
      await tx
        .update(shops)
        // Saving the address again is what the bounce notice asks of the owner.
        .set({
          bookkeeperEmailSetAt: input.now,
          bookkeeperEmailSetByPersonId: input.personId,
          bookkeeperBouncedAt: null,
        })
        .where(eq(shops.id, input.shopId));
      const change = current.setByPersonId === input.personId ? "resaved" : "vouched";
      return { change, confirmed: current.confirmedAt !== null };
    }
    await tx
      .update(shops)
      .set({
        ...BOOKKEEPER_CLEARED,
        bookkeeperEmail: input.email,
        bookkeeperEmailSetAt: input.now,
        bookkeeperEmailSetByPersonId: input.personId,
        bookkeeperSentMonth: bookkeeperMonthOnSet(input.now, input.timeZone),
      })
      .where(eq(shops.id, input.shopId));
    // The old address's month-end links stop nothing on the new one.
    await withdrawUnspentCapabilities(tx, { purpose: "bookkeeper_stop", shopId: input.shopId });
    const change: BookkeeperChange = current.email === null ? "set" : "changed";
    return { change, confirmed: false };
  });
}

/** Returns the raw token for the URL; only its hash is stored. */
export async function issueBookkeeperConfirmation(
  db: DbExecutor,
  input: { shopId: string; email: string; now: Date },
): Promise<{ token: string; expiresAt: Date } | null> {
  const token = createBearerToken();
  const expiresAt = new Date(input.now.getTime() + BOOKKEEPER_CONFIRMATION_TTL_MS);
  const issued = await db
    .update(shops)
    .set({
      bookkeeperConfirmTokenHash: hashBearerToken(token),
      bookkeeperConfirmExpiresAt: expiresAt,
    })
    .where(
      and(
        eq(shops.id, input.shopId),
        eq(shops.bookkeeperEmail, input.email),
        isNull(shops.bookkeeperConfirmedAt),
      ),
    )
    .returning({ id: shops.id });
  return issued.length > 0 ? { token, expiresAt } : null;
}

function liveLink(token: string, now: Date) {
  return and(
    eq(shops.bookkeeperConfirmTokenHash, hashBearerToken(token)),
    isNull(shops.bookkeeperConfirmedAt),
    gt(shops.bookkeeperConfirmExpiresAt, now),
    isNotNull(shops.bookkeeperEmail),
  );
}

/**
 * Read-only: what the confirm page shows for a link that would still work, or
 * null for an unknown, spent, expired or replaced one.
 */
export async function checkBookkeeperConfirmation(
  db: DbExecutor,
  input: { token: string; now: Date },
): Promise<{ shopName: string; email: string } | null> {
  const [row] = await db
    .select({ shopName: shops.name, email: shops.bookkeeperEmail })
    .from(shops)
    .where(liveLink(input.token, input.now))
    .limit(1);
  return row?.email ? { shopName: row.shopName, email: row.email } : null;
}

/** Whether this exact link confirmed the address on file: the page's only success signal. */
export async function wasBookkeeperConfirmed(
  db: DbExecutor,
  input: { token: string },
): Promise<{ shopName: string } | null> {
  const [row] = await db
    .select({ shopName: shops.name })
    .from(shops)
    .where(
      and(
        eq(shops.bookkeeperConfirmTokenHash, hashBearerToken(input.token)),
        isNotNull(shops.bookkeeperConfirmedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Whether a token is a bookkeeper's link the shop still holds, live or not. */
export async function isBookkeeperToken(
  db: DbExecutor,
  input: { token: string },
): Promise<boolean> {
  const [row] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(eq(shops.bookkeeperConfirmTokenHash, hashBearerToken(input.token)))
    .limit(1);
  return row !== undefined;
}

/**
 * Consumes the link: stamps the address confirmed only while the link is
 * live, so a link whose address was changed (which cleared its hash),
 * replaced, used or expired confirms nothing. Confirming is a badge:
 * it touches no claim, and the owners hear the inbox said yes.
 */
export async function consumeBookkeeperConfirmation(
  db: AppDb,
  input: { token: string; now: Date; origin?: string | null; provider?: NotificationProvider },
): Promise<{ shopId: string } | null> {
  const confirmed = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: shops.id,
        email: shops.bookkeeperEmail,
      })
      .from(shops)
      .where(liveLink(input.token, input.now))
      .for("no key update");
    if (!row?.email) return null;
    await tx.update(shops).set({ bookkeeperConfirmedAt: input.now }).where(eq(shops.id, row.id));
    return { shopId: row.id, email: row.email };
  });
  if (!confirmed) return null;
  await tellOwnersAboutBookkeeper(db, {
    shopId: confirmed.shopId,
    what: { event: "confirmed", email: confirmed.email },
    at: input.now,
    ...delivery(input),
  });
  return { shopId: confirmed.shopId };
}

function delivery(input: { origin?: string | null; provider?: NotificationProvider }) {
  return {
    ...(input.origin === undefined ? {} : { origin: input.origin }),
    ...(input.provider ? { provider: input.provider } : {}),
  };
}

/**
 * Every real shop whose bookkeeper confirmed their address: the daily pass's
 * candidates. The pass re-checks the setter's standing itself.
 */
export async function listBookkeeperShops(db: DbExecutor) {
  return db
    .select({
      id: shops.id,
      slug: shops.slug,
      name: shops.name,
      timezone: shops.timezone,
      currency: shops.currency,
      defaultLocale: shops.defaultLocale,
      email: shops.bookkeeperEmail,
      setByPersonId: shops.bookkeeperEmailSetByPersonId,
      sentMonth: shops.bookkeeperSentMonth,
    })
    .from(shops)
    .where(and(eq(shops.isDemo, false), isNotNull(shops.bookkeeperEmail)));
}

/**
 * One statement, so two passes send once and an address changed mid-pass is never mailed the old
 * one's files. The winner gets that month's stop link; null when this caller lost.
 */
export async function claimBookkeeperMonth(
  db: AppDb,
  input: { shopId: string; email: string; setByPersonId: string; month: string },
): Promise<{ stopToken: string; claimedUnder: Date } | null> {
  return db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(shops)
      .set({ bookkeeperSentMonth: input.month })
      .where(
        and(
          eq(shops.id, input.shopId),
          eq(shops.bookkeeperEmail, input.email),
          eq(shops.bookkeeperEmailSetByPersonId, input.setByPersonId),
          or(isNull(shops.bookkeeperSentMonth), lt(shops.bookkeeperSentMonth, input.month)),
        ),
      )
      .returning({ claimedUnder: shops.bookkeeperEmailSetAt });
    if (!claimed?.claimedUnder) return null;
    const stopToken = await issueCapability(tx, {
      purpose: "bookkeeper_stop",
      shopId: input.shopId,
      subjectId: input.email,
    });
    return { stopToken, claimedUnder: claimed.claimedUnder };
  });
}

/**
 * Only while the claim is still this one: an address changed mid-send may land on the same month,
 * so the month alone would match the new address's row.
 */
export async function releaseBookkeeperMonth(
  db: DbExecutor,
  input: {
    shopId: string;
    month: string;
    email: string;
    /** When the address was last saved, from {@link claimBookkeeperMonth}. */
    claimedUnder: Date;
    previous: string | null;
  },
): Promise<void> {
  await db
    .update(shops)
    .set({ bookkeeperSentMonth: input.previous })
    .where(
      and(
        eq(shops.id, input.shopId),
        eq(shops.bookkeeperSentMonth, input.month),
        eq(shops.bookkeeperEmail, input.email),
        eq(shops.bookkeeperEmailSetAt, input.claimedUnder),
      ),
    );
}

/** Asked just before the send, so an address changed after the claim is never mailed the files. */
export async function bookkeeperClaimStands(
  db: DbExecutor,
  input: { shopId: string; month: string; email: string; claimedUnder: Date },
): Promise<boolean> {
  const [row] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(
      and(
        eq(shops.id, input.shopId),
        eq(shops.bookkeeperSentMonth, input.month),
        eq(shops.bookkeeperEmail, input.email),
        eq(shops.bookkeeperEmailSetAt, input.claimedUnder),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Only this claim's own link goes; an earlier month's email may still be in the inbox. */
export async function withdrawBookkeeperClaimStop(
  db: DbExecutor,
  input: { shopId: string; stopToken: string },
): Promise<void> {
  await withdrawUnspentCapabilities(db, {
    purpose: "bookkeeper_stop",
    shopId: input.shopId,
    only: input.stopToken,
  });
}

/** Once a month's email is delivered, a forwarded older email stops nothing. */
export async function keepOnlyNewestBookkeeperStop(
  db: DbExecutor,
  input: { shopId: string; stopToken: string },
): Promise<void> {
  await withdrawUnspentCapabilities(db, {
    purpose: "bookkeeper_stop",
    shopId: input.shopId,
    except: input.stopToken,
  });
}

/** What SES said about a month-end send, as the delivery webhook reads it. */
export type BookkeeperDeliveryOutcome = "bounced" | "delivered";

/**
 * An outcome for an address since changed changes nothing. A permanent bounce stamps
 * `bookkeeper_bounced_at` and tells the owners once; a later delivery clears it.
 */
export async function recordBookkeeperDeliveryOutcome(
  db: AppDb,
  input: {
    shopId: string;
    recipient: string;
    outcome: BookkeeperDeliveryOutcome;
    at: Date;
    origin?: string | null;
    provider?: NotificationProvider;
  },
): Promise<"bounced" | "cleared" | "unchanged"> {
  const sameAddress = and(
    eq(shops.id, input.shopId),
    eq(sql`lower(${shops.bookkeeperEmail})`, input.recipient.trim().toLowerCase()),
  );
  if (input.outcome === "delivered") {
    const cleared = await db
      .update(shops)
      .set({ bookkeeperBouncedAt: null })
      .where(and(sameAddress, lt(shops.bookkeeperBouncedAt, input.at)))
      .returning({ id: shops.id });
    return cleared.length > 0 ? "cleared" : "unchanged";
  }
  const [stamped] = await db
    .update(shops)
    .set({ bookkeeperBouncedAt: input.at })
    .where(and(sameAddress, isNull(shops.bookkeeperBouncedAt)))
    .returning({ email: shops.bookkeeperEmail });
  if (!stamped?.email) return "unchanged";
  // No month: the shop row's month may already be the next one's claim.
  await tellOwnersAboutBookkeeper(db, {
    shopId: input.shopId,
    what: { event: "bounced", email: stamped.email },
    at: input.at,
    ...delivery(input),
  });
  return "bounced";
}

export type BookkeeperStopContext = {
  shopName: string;
  /** The address this link went to is no longer on file, or the link was used. */
  alreadyStopped: boolean;
};

export async function resolveBookkeeperStopToken(
  db: DbExecutor,
  token: string,
): Promise<BookkeeperStopContext | null> {
  const capability = await verifyCapability(db, { purpose: "bookkeeper_stop", token });
  if (!capability) return null;
  const [row] = await db
    .select({ shopName: shops.name, email: shops.bookkeeperEmail })
    .from(shops)
    .where(eq(shops.id, capability.shopId))
    .limit(1);
  if (!row) return null;
  const named = row.email !== null && row.email.toLowerCase() === capability.subjectId;
  return { shopName: row.shopName, alreadyStopped: capability.usedAt !== null || !named };
}

/** The spent link stays, so a second click reads as stopped (H-20261014-stale-roll-call-recipients). */
export async function stopBookkeeperByToken(
  db: AppDb,
  input: { token: string; now?: Date; origin?: string | null; provider?: NotificationProvider },
): Promise<BookkeeperStopContext | null> {
  const now = input.now ?? nowDate();
  const stopped = await db.transaction(async (tx) => {
    // The shop row first, then the link: the order an address save and an erasure take.
    const known = await verifyCapability(tx, { purpose: "bookkeeper_stop", token: input.token });
    if (!known) return null;
    const [row] = await tx
      .select({ id: shops.id, name: shops.name, email: shops.bookkeeperEmail })
      .from(shops)
      .where(eq(shops.id, known.shopId))
      .for("no key update");
    const spent = await spendCapability(tx, {
      purpose: "bookkeeper_stop",
      token: input.token,
      now,
    });
    if (!spent || !row?.email || row.email.toLowerCase() !== spent.subjectId) return null;
    await tx.update(shops).set(BOOKKEEPER_CLEARED).where(eq(shops.id, row.id));
    await withdrawUnspentCapabilities(tx, { purpose: "bookkeeper_stop", shopId: row.id });
    await recordActivityRow(tx, {
      shopId: row.id,
      actorPersonId: null,
      systemReason: "bookkeeper_stopped",
      code: "bookkeeper_email_stopped",
      params: {},
      occurredAt: now,
    });
    return { id: row.id, name: row.name, email: row.email };
  });
  if (!stopped) return resolveBookkeeperStopToken(db, input.token);
  await tellOwnersAboutBookkeeper(db, {
    shopId: stopped.id,
    what: { event: "cleared", by: "recipient", email: stopped.email },
    at: now,
    ...delivery(input),
  });
  return { shopName: stopped.name, alreadyStopped: false };
}

/** What the owners are told about the bookkeeper's address. */
export type BookkeeperOwnerEvent =
  | { event: "set" | "changed" | "vouched"; email: string; actorName: string }
  | { event: "cleared"; actorName: string }
  | { event: "cleared"; by: "recipient"; email: string }
  | { event: "cleared"; by: "erasure" }
  | { event: "confirmed"; email: string }
  | { event: "sent"; email: string; month: string }
  | { event: "bounced"; email: string };

export type BookkeeperNoticeRecipient = {
  personId: string | null;
  fullName: string | null;
  email: string;
  locale: string | null;
};

/** Owners with a login; failing those, managers except the actor; failing both, the shop's confirmed contact. */
export async function bookkeeperNoticeRecipients(
  db: DbExecutor,
  input: { shopId: string; actorPersonId?: string | null },
): Promise<BookkeeperNoticeRecipient[]> {
  const owners = await ownerLogins(db, input.shopId);
  if (owners.length > 0) return owners;
  const managers = (await roleLogins(db, input.shopId, "manager")).filter(
    (manager) => manager.personId !== input.actorPersonId,
  );
  if (managers.length > 0) return managers;
  const [shop] = await db
    .select({ email: shops.contactEmail })
    .from(shops)
    .where(eq(shops.id, input.shopId))
    .limit(1);
  if (!shop?.email) return [];
  return [{ personId: null, fullName: null, email: shop.email, locale: null }];
}

/** Never throws: the act it reports already happened. Returns how many went. */
export async function tellOwnersAboutBookkeeper(
  db: AppDb,
  input: {
    shopId: string;
    what: BookkeeperOwnerEvent;
    at: Date;
    /** Who acted, left out of the managers' fallback. */
    actorPersonId?: string | null;
    origin?: string | null;
    provider?: NotificationProvider;
  },
): Promise<number> {
  const origin = input.origin === undefined ? publicAppUrl() : input.origin;
  if (!origin) return 0;
  try {
    const [shop] = await db
      .select({
        name: shops.name,
        slug: shops.slug,
        defaultLocale: shops.defaultLocale,
        isDemo: shops.isDemo,
      })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .limit(1);
    if (!shop || shop.isDemo) return 0;
    const recipients = await bookkeeperNoticeRecipients(db, {
      shopId: input.shopId,
      actorPersonId: input.actorPersonId ?? null,
    });
    let sent = 0;
    for (const recipient of recipients) {
      const delivery = await sendNotification(
        db,
        {
          kind: "bookkeeper_notice",
          shopId: input.shopId,
          personId: recipient.personId,
          to: recipient.email,
          locale: recipientLocale(recipient.locale, shop.defaultLocale),
          recipientName: recipient.fullName,
          shopName: shop.name,
          reportsUrl: `${origin}${shopPath(shop.slug, "settings", "bookkeeper")}`,
          at: input.at,
          ...input.what,
        },
        input.provider,
      );
      if (delivery.status === "sent") sent += 1;
    }
    return sent;
  } catch (error) {
    log("bookkeeper.owner_notice_failed", "error", {
      shopId: input.shopId,
      event: input.what.event,
      error: error instanceof Error ? error.name : "unknown",
    });
    return 0;
  }
}
