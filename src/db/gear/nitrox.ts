import { and, eq, isNull, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { bookings, cards, shops } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { isDiver } from "@/lib/bookings/participant-types";
import { shopOffersNitrox } from "@/lib/gear/rentals";

/**
 * A card authorizes an enriched-air fill when it is `verified`, live, and — if
 * it was brought in by the contact importer — a staffer has confirmed it here
 * (ADR 20260724-import-verified-cards). An imported nitrox card lands `verified`
 * so it can never be a boarding blocker, but the actual fill is the single
 * highest-consequence gate (wrong mix → oxygen toxicity), and a nitrox card
 * carries no expiry to catch a bad import later — so the fill specifically waits
 * for the one-tap confirm (`reviewedAt`) that clears `importedAt`. A card
 * entered by hand (no `importedAt`) is unaffected. `dive-domain-expert` review
 * carved this out; every fill-gate read must share this exact predicate.
 */
export const authorizesNitroxFill = and(
  eq(cards.kind, "nitrox"),
  eq(cards.status, "verified"),
  isNull(cards.deletedAt),
  sql`(${cards.importedAt} is null or ${cards.reviewedAt} is not null)`,
);

/** The set of personIds whose nitrox card authorizes a fill — the gate, in bulk. */
export async function verifiedNitroxPersonIds(
  db: DbExecutor,
  shopId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ personId: cards.personId })
    .from(cards)
    .where(and(eq(cards.shopId, shopId), authorizesNitroxFill));
  return new Set(rows.map((r) => r.personId));
}

/**
 * The set of personIds this shop holds *any* live nitrox card for, sighted or
 * not — deliberately **not** a gate, and never to be mistaken for one.
 *
 * It answers one question, for one surface: has this diver already given us
 * their card? The rental-fit form asks for a nitrox number when a diver ticks
 * "I'd like nitrox", and without this it would go on asking after they had
 * answered — a card typed at 9pm lands `pending`, and a form that reads only
 * `authorizesNitroxFill` cannot tell "we have it, a staffer will check it"
 * apart from "we have nothing", so it would show the same empty boxes on the
 * next page load. That is the ask-and-discard failure ADR
 * 20260814-self-declared-cards exists against.
 *
 * Every fill, boarding and readiness decision still reads
 * `authorizesNitroxFill` above. This one only decides which sentence a diver
 * sees.
 */
export async function nitroxCardOnFilePersonIds(db: AppDb, shopId: string): Promise<Set<string>> {
  const rows = await db
    .select({ personId: cards.personId })
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.kind, "nitrox"), isNull(cards.deletedAt)));
  return new Set(rows.map((r) => r.personId));
}

export type SetBookingNitroxOutcome =
  | { ok: true; wantsNitrox: boolean; certified: boolean }
  | { ok: false; reason: "booking_unavailable" };

/**
 * Record whether a diver wants enriched air on one booking — billed per dive.
 *
 * A diver may *request* enriched air before their nitrox card is on file: the
 * request is recorded and `certified` reports whether a verified card backs it
 * right now, so the shop and diver are flagged rather than silently refused.
 * The request is NOT a fill authorization — the actual tank is gated live
 * downstream (the prep list, the manifest, and the Today queue all re-check the
 * verified card and fall back to air when it is missing), so an uncertified
 * request can never turn into a nitrox tank until a card is verified. Turning
 * the request *off* is always allowed.
 *
 * A request to turn it *on* is refused outright (silently downgraded to false,
 * same shape as any other clear) when the shop's rental catalog doesn't
 * include nitrox — most shops don't fill it at all, and the UI that would
 * offer this checkbox is hidden for them, so this is the write-time backstop
 * for a request that reaches here some other way (a stale form, a disabled
 * shop that never wiped its old capability link).
 */
export async function setBookingNitrox(
  db: AppDb,
  input: { shopId: string; bookingId: string; wantsNitrox: boolean },
): Promise<SetBookingNitroxOutcome> {
  return db.transaction(async (tx): Promise<SetBookingNitroxOutcome> => {
    const [booking] = await tx
      .select({
        id: bookings.id,
        personId: bookings.personId,
        participantType: bookings.participantType,
      })
      .from(bookings)
      .where(
        and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId), seatNotCancelled),
      )
      .limit(1);
    if (!booking) return { ok: false, reason: "booking_unavailable" };

    // Enriched air is a gas a diver breathes. A snorkeler's or a rider's seat
    // is never given a fill, the same quiet "no" a shop that fills no nitrox
    // gives, rather than a write the column's check would throw on (ADR
    // 20261007-participant-types).
    let wantsNitrox = input.wantsNitrox && isDiver(booking.participantType);
    if (wantsNitrox) {
      const [shop] = await tx
        .select({ rentalItems: shops.rentalItems })
        .from(shops)
        .where(eq(shops.id, input.shopId))
        .limit(1);
      if (!shop || !shopOffersNitrox(shop.rentalItems)) wantsNitrox = false;
    }

    let certified = true;
    if (wantsNitrox) {
      const [card] = await tx
        .select({ id: cards.id })
        .from(cards)
        .where(
          and(
            eq(cards.shopId, input.shopId),
            eq(cards.kind, "nitrox"),
            eq(cards.personId, booking.personId),
            authorizesNitroxFill,
          ),
        )
        .limit(1);
      certified = Boolean(card);
    }

    await tx.update(bookings).set({ wantsNitrox }).where(eq(bookings.id, booking.id));
    return { ok: true, wantsNitrox, certified };
  });
}
