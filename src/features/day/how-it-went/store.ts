import { and, asc, eq, isNotNull } from "drizzle-orm";
import { canPersonExportIncidentRecord } from "@/db/accounts/authz";
import { getTripManifests, listCountedAboardBlockedByTrip } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { rentalFitByBooking } from "@/db/gear/rental-fit";
import { activityEventsAllAudiences } from "@/db/schema/index";
import { getIncidentExport } from "@/features/safety/incident-export";
import type { TripManifest } from "@/lib/boarding/manifests";
import { isTurnAwayReason, type TurnAwayReason } from "@/lib/boarding/turn-away";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";
import { type HowItWent, howItWent, seatsTurnedAway } from "./rules";

/**
 * The marks the live manifest does not settle, per checkpoint: a dock mark two
 * devices disagree on (ADR 20261112-roll-call-observes-evidence) and a mark
 * waiting on the crew's review. Seats by booking id, crew by name.
 */
function unsettledMarks(manifests: readonly TripManifest[]): Map<string, Set<string>> {
  const byCheckpoint = new Map<string, Set<string>>();
  for (const manifest of manifests) {
    const keys = new Set<string>();
    const dock = manifest.checkpoint === "departure";
    for (const diver of manifest.divers) {
      if ((dock && diver.rollCall?.evidenceConflict) || diver.historicalReviewRequired) {
        keys.add(diver.bookingId);
      }
    }
    for (const member of manifest.crew) {
      if (member.rollCall?.evidenceConflict || member.historicalReviewRequired) {
        keys.add(member.fullName);
      }
    }
    byCheckpoint.set(manifest.checkpoint, keys);
  }
  return byCheckpoint;
}

/**
 * The refusals the activity trail kept, by booking: a seat the crew later boarded is `booked`
 * again and its row no longer says the desk turned it away.
 */
async function refusalsKept(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<Map<string, { reason: TurnAwayReason | null; at: Date }>> {
  const rows = await db
    .select({
      bookingId: activityEventsAllAudiences.bookingId,
      params: activityEventsAllAudiences.params,
      occurredAt: activityEventsAllAudiences.occurredAt,
    })
    .from(activityEventsAllAudiences)
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        eq(activityEventsAllAudiences.tripId, tripId),
        eq(activityEventsAllAudiences.code, "booking_turned_away"),
        isNotNull(activityEventsAllAudiences.bookingId),
      ),
    )
    // The latest refusal wins when a seat was refused twice.
    .orderBy(asc(activityEventsAllAudiences.occurredAt), asc(activityEventsAllAudiences.seq));
  const kept = new Map<string, { reason: TurnAwayReason | null; at: Date }>();
  for (const row of rows) {
    if (!row.bookingId) continue;
    const reason = (row.params as { reason?: unknown } | null)?.reason;
    kept.set(row.bookingId, {
      reason: typeof reason === "string" && isTurnAwayReason(reason) ? reason : null,
      at: row.occurredAt,
    });
  }
  return kept;
}

export type HowItWentMeta = {
  shopName: string;
  tripTitle: string;
  tripStartsAt: string;
  tripEndsAt: string;
  timezone: string;
  boatName: string | null;
};

/**
 * **How it went, for one departure** (glossary): the owner's short account,
 * composed by `howItWent` (src/features/day/how-it-went/rules.ts) from the departure log's
 * own document, the readiness each boarding mark kept, and when each seat's
 * rental fit was stated. The gate is the departure log's (owner-only,
 * checked against the database), because it reads the same record.
 *
 * `page` is null for another shop's trip: tenancy is the caller's shop.
 */
export async function getHowItWentPage(
  db: AppDb,
  shopId: string,
  tripId: string,
  personId: string,
  now: Date = nowDate(),
): Promise<
  { allowed: false } | { allowed: true; page: { meta: HowItWentMeta; recap: HowItWent } | null }
> {
  if (!(await canPersonExportIncidentRecord(db, shopId, personId))) return { allowed: false };
  const [doc, blocked, fits, manifests] = await Promise.all([
    getIncidentExport(db, shopId, tripId, personId, now),
    listCountedAboardBlockedByTrip(db, shopId, [tripId]),
    rentalFitByBooking(db, shopId, tripId),
    getTripManifests(db, shopId, tripId),
  ]);
  if (!doc) return { allowed: true, page: null };
  const refused = await refusalsKept(db, shopId, tripId);
  const recap = howItWent({
    checkpoints: doc.meta.checkpoints,
    roster: doc.roster,
    crew: doc.crew,
    turnedAway: seatsTurnedAway(
      doc.turnedAway,
      doc.roster,
      (manifests ?? []).flatMap((manifest) => manifest.divers),
      refused,
    ),
    executedDives: doc.executedDives,
    timeline: doc.timeline,
    unsettled: unsettledMarks(manifests ?? []),
    countedAboardBlocked: blocked.get(tripId) ?? new Map(),
    fitStatedAt: new Map(
      [...fits].map(([bookingId, fit]) => [bookingId, fit?.fitStatedAt ?? null]),
    ),
    span: {
      from: shopDayBounds(new Date(doc.meta.tripStartsAt), doc.meta.timezone).from,
      to: shopDayBounds(new Date(doc.meta.tripEndsAt), doc.meta.timezone).to,
    },
  });
  return {
    allowed: true,
    page: {
      meta: {
        shopName: doc.meta.shopName,
        tripTitle: doc.meta.tripTitle,
        tripStartsAt: doc.meta.tripStartsAt,
        tripEndsAt: doc.meta.tripEndsAt,
        timezone: doc.meta.timezone,
        boatName: doc.boatSafety?.boatName ?? null,
      },
      recap,
    },
  };
}
