import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import type { DiveSpecialty } from "@/db/schema";
import { diveSites, tripDives, tripRequirements, trips } from "@/db/schema";
import { tripDetailsAreEditable } from "@/db/trips/trip-editability";
import { liveTrip } from "@/db/trips/trips-live";
import type { SiteCertRequirement } from "@/lib/boarding/readiness";
import { combineSiteRequirements } from "@/lib/boarding/readiness";
import { nowDate } from "@/lib/time/clock";
import {
  parseRequirement,
  requirementDemandsNothing,
  unionRequirements,
} from "@/lib/waivers/requirement";

export async function getTripRequirements(db: DbExecutor, shopId: string, tripId: string) {
  const [requirement] = await db
    .select()
    .from(tripRequirements)
    .where(and(eq(tripRequirements.shopId, shopId), eq(tripRequirements.tripId, tripId)))
    .limit(1);
  return requirement ?? null;
}

type CertLevel = "open_water" | "advanced_open_water" | "rescue" | "divemaster" | "instructor";

export async function upsertTripRequirements(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    requiresWaiver: boolean;
    minimumCertificationLevel: CertLevel | null;
    requiredSpecialties: DiveSpecialty[];
    requiresNitrox: boolean;
    requiresPayment: boolean;
    /**
     * Staff ticked "keep Open Water" on a level that is still the default: the
     * level stands as chosen without being changed.
     */
    keepLevelAsChosen?: boolean;
  },
) {
  return db.transaction(async (tx) => {
    const { keepLevelAsChosen = false, ...requirementInput } = input;
    const [trip] = await tx
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId), liveTrip()))
      .limit(1)
      .for("update");
    if (!trip || !(await tripDetailsAreEditable(tx, input.shopId, input.tripId))) return null;
    // The default stays the default only while the level is unchanged: the
    // form re-sends the select with every save, so ticking payment is not
    // choosing a level, and changing it is. Read against the stored row, inside the one statement.
    const [requirement] = await tx
      .insert(tripRequirements)
      .values({ ...requirementInput, minimumCertificationIsDefault: false })
      .onConflictDoUpdate({
        target: tripRequirements.tripId,
        set: {
          requiresWaiver: input.requiresWaiver,
          minimumCertificationLevel: input.minimumCertificationLevel,
          minimumCertificationIsDefault: keepLevelAsChosen
            ? false
            : sql`${tripRequirements.minimumCertificationIsDefault} and ${tripRequirements.minimumCertificationLevel} is not distinct from ${input.minimumCertificationLevel}::certification_level`,
          requiredSpecialties: input.requiredSpecialties,
          requiresNitrox: input.requiresNitrox,
          requiresPayment: input.requiresPayment,
          updatedAt: nowDate(),
        },
      })
      .returning();
    return requirement ?? null;
  });
}

/**
 * Every site a trip visits, for the cert gate — the site on every one of its
 * ordered dives, never just the first. `trip_dives.dive_site_id` is nullable (a planned
 * dive with no site chosen yet is legal), and the `in (…)` simply never matches
 * those rows.
 *
 * Like `getTripMaxDepthMeters` this deliberately does not filter
 * `dive_sites.deleted_at`: a deleted briefing still governs the historical
 * trip it is attached to. The choice is inherited from the depth advisory
 * rather than decided here — change both together or neither.
 */
export function tripVisitedSites(db: DbExecutor, shopId: string, tripId: string) {
  return (
    db
      .select({
        tripId: trips.id,
        minimumCertificationLevel: diveSites.minimumCertificationLevel,
        requiredSpecialties: diveSites.requiredSpecialties,
        requiresNitrox: diveSites.requiresNitrox,
      })
      .from(trips)
      .innerJoin(
        diveSites,
        sql`${diveSites.id} in (
          select ${tripDives.diveSiteId} from ${tripDives} where ${tripDives.tripId} = ${trips.id}
        )`,
      )
      // `dive_sites.shop_id` as well as the trip's: shop ownership is proven on
      // the query rather than assumed from a dive row's pointer (the CR-007
      // house rule).
      .where(
        and(
          eq(trips.id, tripId),
          eq(trips.shopId, shopId),
          eq(diveSites.shopId, shopId),
          liveTrip(),
        ),
      )
  );
}

/**
 * The inherent cert gate of every dive site a trip visits, folded into one
 * requirement (strictest level, union of specialties, OR of nitrox), or null
 * when the trip has no site or no visited site demands anything. Composed with
 * the trip's own requirement by the readiness service — never a standalone gate.
 *
 * Reading only the primary site is how a deep second-dive site never reached
 * the gate: the depth advisory already spanned the whole itinerary, and the
 * cert/specialty/nitrox gate now matches it.
 */
export async function getTripSiteRequirement(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<SiteCertRequirement | null> {
  const rows = await tripVisitedSites(db, shopId, tripId);
  return combineSiteRequirements(rows);
}

/**
 * **The gate every departure on a page imposes**, composed the same way
 * `getTripRequirements` + `getTripSiteRequirement` compose it for one trip —
 * the trip's own requirement folded with every site it visits — but in two
 * reads for the whole page instead of two per card.
 *
 * A trip appears in the returned map only when it demands *something*. That is
 * the contract the caller needs, because the rule on the public schedule is
 * that a departure asking nothing of anybody renders nothing at all: "no card
 * needed" on every ordinary reef charter is the absence of a rule dressed up as
 * a rule (docs/design/principles.md).
 *
 * The site half reads every ordered dive (`trip_dives`, the only place a
 * planned site lives), for the reason `combineSiteRequirements` exists at all:
 * reading only the first site goes quiet on exactly the two-tank day where
 * dive two is the one that needs the card. Shop ownership is proven on the
 * query rather than inherited from a dive's pointer (the CR-007 house rule), and `dive_sites.deleted_at` is
 * deliberately not filtered, inherited from the depth advisory — change all
 * three together or none.
 */
export async function tripRequirementSummaries(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, SiteCertRequirement>> {
  if (tripIds.length === 0) return new Map();
  // `queryAll`, not `Promise.all`: this takes a `DbExecutor`, so it may be
  // handed a transaction — one pinned client, where a fan-out is queued rather
  // than parallel (src/db/client.ts).
  const [ownRows, siteRows] = await queryAll(db, [
    () =>
      db
        .select({
          tripId: tripRequirements.tripId,
          minimumCertificationLevel: tripRequirements.minimumCertificationLevel,
          requiredSpecialties: tripRequirements.requiredSpecialties,
          requiresNitrox: tripRequirements.requiresNitrox,
        })
        .from(tripRequirements)
        .where(and(eq(tripRequirements.shopId, shopId), inArray(tripRequirements.tripId, tripIds))),
    () =>
      db
        .select({
          tripId: trips.id,
          minimumCertificationLevel: diveSites.minimumCertificationLevel,
          requiredSpecialties: diveSites.requiredSpecialties,
          requiresNitrox: diveSites.requiresNitrox,
        })
        .from(trips)
        .innerJoin(
          diveSites,
          sql`${diveSites.id} in (
            select ${tripDives.diveSiteId} from ${tripDives} where ${tripDives.tripId} = ${trips.id}
          )`,
        )
        .where(
          and(
            inArray(trips.id, tripIds),
            eq(trips.shopId, shopId),
            eq(diveSites.shopId, shopId),
            liveTrip(),
          ),
        ),
  ]);

  const byTrip = new Map<string, SiteCertRequirement>();
  for (const row of [...ownRows, ...siteRows]) {
    byTrip.set(row.tripId, unionRequirements(byTrip.get(row.tripId), parseRequirement(row)));
  }

  const demanding = new Map<string, SiteCertRequirement>();
  for (const [tripId, requirement] of byTrip) {
    if (!requirementDemandsNothing(requirement)) demanding.set(tripId, requirement);
  }
  return demanding;
}

/**
 * The deepest recorded site the trip actually visits — its primary site *and*
 * every site on its ordered dives, because a warning that only looked at the
 * first one would go quiet on exactly the two-tank day where dive two is the
 * deep one.
 *
 * Null when no visited site has a depth on file. `max()` over a nullable column
 * ignores nulls in SQL, which is the behavior we want: one unrecorded site does
 * not erase the depth of the site next to it.
 */
export async function getTripMaxDepthMeters(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<number | null> {
  const [row] = await db
    .select({
      maxDepth: sql<number | null>`max(${diveSites.maxDepthMeters})`,
    })
    .from(trips)
    .innerJoin(
      diveSites,
      sql`${diveSites.id} in (
        select ${tripDives.diveSiteId} from ${tripDives} where ${tripDives.tripId} = ${trips.id}
      )`,
    )
    // `dive_sites.shop_id` as well as the trip's: proving the row belongs to this
    // shop on the query beats relying on the invariant that a dive never points
    // at a foreign site (the CR-007 house rule).
    .where(
      and(eq(trips.id, tripId), eq(trips.shopId, shopId), eq(diveSites.shopId, shopId), liveTrip()),
    );
  return row?.maxDepth ?? null;
}
