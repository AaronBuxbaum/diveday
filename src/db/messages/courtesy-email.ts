import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { issueCapability, verifyCapability } from "@/db/accounts/capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { interests, people, shops } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";

/**
 * Mints a fresh, non-expiring bearer link opting one person out of courtesy
 * email — `seat_offer_commercial`, `trip_recap`, `checkout_recovery` and
 * a deal (Leo — self-serve email unsubscribe; issue #1953).
 * Called once per send, alongside `sendOffer` / `sendDueRecaps` /
 * `deliverSeatOffer`, mirroring `issueInterestUnsubscribeToken`: every
 * courtesy email carries its own working link even if an earlier one is later
 * relied on too, and the token never expires — an expired opt-out link would
 * leave someone unable to stop the emails, silently.
 */
export async function issuePersonCourtesyEmailUnsubscribeToken(
  db: AppDb,
  input: { shopId: string; personId: string },
): Promise<string> {
  return issueCapability(db, {
    purpose: "courtesy_email_unsubscribe",
    shopId: input.shopId,
    subjectId: input.personId,
  });
}

/**
 * The person a courtesy email is really going to, found by address rather than
 * by id — for the one send that is keyed to something other than a person.
 *
 * Abandoned-checkout recovery writes to `booking_checkouts.customer_email`, the
 * address the submitter typed at checkout. A party checkout covers several
 * bookings with no lead marker (see the column's own comment in `schema.ts`), so
 * "the purchaser" cannot be re-derived from the join — the address is the only
 * handle there is, and consent has to be resolved through it.
 *
 * Case-insensitive, mirroring the `lower(email)` unique index, and blind to
 * removed records: a deleted person is not somebody to email either way.
 * Returns `null` when the address belongs to nobody in this shop, which is the
 * caller's signal that it has no opt-out to honour and no token to mint —
 * never a signal that the check passed
 * (ADR 20260814-checkout-recovery-is-commercial).
 */
export async function findCourtesyEmailRecipientByAddress(
  db: DbExecutor,
  input: { shopId: string; email: string },
): Promise<{ personId: string; optedOut: boolean; locale: string | null } | null> {
  const [row] = await db
    .select({ id: people.id, optOutAt: people.courtesyEmailOptOutAt, locale: people.locale })
    .from(people)
    .where(
      and(
        eq(people.shopId, input.shopId),
        sql`lower(${people.email}) = lower(${input.email})`,
        isNull(people.deletedAt),
      ),
    )
    .limit(1);
  return row ? { personId: row.id, optedOut: row.optOutAt !== null, locale: row.locale } : null;
}

export type CourtesyEmailUnsubscribeContext = {
  shopId: string;
  shopName: string;
  personId: string;
  alreadyOptedOut: boolean;
};

/**
 * Resolves a bearer token to the person it names, or null for anything that
 * must read as "this link isn't available" — an unknown token or a
 * since-deleted shop. Deliberately does not treat an already-opted-out person
 * as invalid, the same reasoning as `resolveInterestUnsubscribeToken`:
 * a diver clicking an old email's link twice should see a real
 * "you're already unsubscribed" state, not a dead link.
 */
export async function resolveCourtesyEmailUnsubscribeToken(
  db: DbExecutor,
  token: string,
): Promise<CourtesyEmailUnsubscribeContext | null> {
  const capability = await verifyCapability(db, { purpose: "courtesy_email_unsubscribe", token });
  if (!capability) return null;
  const [row] = await db
    .select({
      personShopId: people.shopId,
      shopName: shops.name,
      personId: people.id,
      courtesyEmailOptOutAt: people.courtesyEmailOptOutAt,
    })
    .from(people)
    .innerJoin(shops, eq(shops.id, people.shopId))
    // diveday:allow-deleted-people: a by-id read of the person the link was minted for; a removed record can still be opted out, which only stops mail.
    .where(eq(people.id, capability.subjectId))
    .limit(1);
  if (!row) return null;
  // Defense in depth, mirroring `resolveInterestUnsubscribeToken`: nothing
  // legitimate can cause the capability's own shopId to drift from its
  // person's, but a resolved identity must never be trusted past that check.
  if (capability.shopId !== row.personShopId) return null;
  return {
    shopId: row.personShopId,
    shopName: row.shopName,
    personId: row.personId,
    alreadyOptedOut: row.courtesyEmailOptOutAt !== null,
  };
}

/**
 * The one mutating step a diver's own unsubscribe click drives: resolves the
 * token, then opts the person it names out of courtesy email. Idempotent — a
 * token clicked twice just confirms the same outcome rather than erroring.
 */
export async function optOutPersonFromCourtesyEmailByToken(
  db: AppDb,
  input: { token: string; now?: Date },
): Promise<CourtesyEmailUnsubscribeContext | null> {
  const context = await resolveCourtesyEmailUnsubscribeToken(db, input.token);
  if (!context) return null;
  await db
    .update(people)
    .set({ courtesyEmailOptOutAt: input.now ?? nowDate() })
    .where(and(eq(people.id, context.personId), isNull(people.courtesyEmailOptOutAt)));
  return context;
}

/**
 * A spam complaint is an unsubscribe, made the loud way.
 *
 * SES's account-level suppression already refuses the next send to a
 * complained-about address (`infra-stack.ts` S8), which protects the sending
 * reputation. This is the app's own half of the promise a sender makes
 * (ADR 20260902-sender-standards-for-ses): the record the shop reads stops
 * offering that person courtesy mail — `people.courtesyEmailOptOutAt`, and
 * every open last-minute-list interest of theirs — so a staffer never sees a
 * "send" that the provider is silently swallowing, and a later change of
 * address on the record does not quietly resume mail somebody reported.
 *
 * Keyed by address within one shop, because a complaint names an address and
 * a message tag names a shop (`SES_SHOP_TAG`) and nothing else; every person
 * in the shop at that address is opted out. Idempotent, and blind to deleted
 * records. Transactional mail (a confirmation, a waiver link) is untouched by
 * design — the same rule `courtesyEmailOptOutAt` has always had.
 */
export async function optOutAddressAfterComplaint(
  db: AppDb,
  input: { shopId: string; email: string; now?: Date },
): Promise<{ people: number; listEntries: number }> {
  const at = input.now ?? nowDate();
  const matching = await db
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.shopId, input.shopId),
        sql`lower(${people.email}) = lower(${input.email})`,
        isNull(people.deletedAt),
      ),
    );
  if (matching.length === 0) return { people: 0, listEntries: 0 };
  const ids = matching.map((row) => row.id);

  const optedOut = await db
    .update(people)
    .set({ courtesyEmailOptOutAt: at })
    .where(
      and(
        eq(people.shopId, input.shopId),
        inArray(people.id, ids),
        isNull(people.courtesyEmailOptOutAt),
      ),
    )
    .returning({ id: people.id });
  const unsubscribed = await db
    .update(interests)
    .set({ closedAt: at, closedAs: "unsubscribed" })
    .where(
      and(
        eq(interests.shopId, input.shopId),
        eq(interests.scope, "anytime"),
        inArray(interests.personId, ids),
        isNull(interests.closedAt),
      ),
    )
    .returning({ id: interests.id });
  return { people: optedOut.length, listEntries: unsubscribed.length };
}
