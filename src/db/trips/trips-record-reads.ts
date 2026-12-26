import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import { cache } from "react";
import type { AppDb, DbExecutor } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
import {
  bookings,
  courses,
  diveSites,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  tripDives,
  tripScheduleDays,
  trips,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import type { SpokenLanguageTag } from "@/lib/people/spoken-languages";
import { sellableSeats } from "@/lib/safety/boat-safety";
import type { DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import { primaryLanguage } from "@/lib/text/primary-language";
import { nowDate } from "@/lib/time/clock";
import { tripPrimarySiteId } from "./trip-primary-site";
import { notRehearsal } from "./trips-live";
import {
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
  tripBoatCertifiedTotalPersons,
  tripRosterDivers,
  tripRosterSize,
  tripRosterSnorkelers,
} from "./trips-queries";

/**
 * "Does this shop have a departure with this id?" — nothing about it, just
 * whether the row is there.
 *
 * Read by `src/proxy.ts` before the static shell of a `/s/<shop>/trips/<id>`
 * request, so that an id naming no departure answers a real 404 rather than a
 * 200 whose body says otherwise (ADR
 * 20260912-the-public-namespace-refuses-at-the-edge).
 *
 * **On the board, and nothing beyond that** — the `trips` view and no other
 * predicate. The filter is here because every public reader of a departure
 * carries it and therefore 404s a deleted one anyway (`getTripWithBooked`
 * below, which the page, the `.ics` route and the arrival card all read
 * through), so refusing a removed departure at the edge
 * matches the page rather than overruling it — and `scripts/check-live-trips.mjs`
 * exists to stop a reader of this table quietly meaning "tombstones too".
 *
 * Status and `isPrivate` are deliberately *not* here. Each is a reason a page
 * declines to render a departure that is still on the board, and the page
 * answers them at 200 on purpose: a cancelled departure gets its own soft
 * landing, and a private one is still served to whoever holds its link. The
 * edge refusing either would be stricter than the page, which is the one
 * failure this whole mechanism must not have.
 */
export async function tripExistsForShop(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: trips.id })
    .from(trips)
    // A rehearsal is never public (ADR 20261012-rehearsal-departures): its URL
    // is refused at the edge like a departure that does not exist.
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), notRehearsal(trips)))
    .limit(1);
  return rows.length > 0;
}

/**
 * True only when every trip named by one offline-sync batch belongs to this
 * authenticated shop. Refuse the whole batch on a missing or foreign trip so
 * the event writer cannot turn a tenant mismatch into a settled per-event
 * rejection that the device would later purge.
 */
export async function offlineSyncTripsBelongToShop(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<boolean> {
  if (tripIds.length === 0) return false;
  const rows = await db
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), inArray(trips.id, [...new Set(tripIds)])));
  return rows.length === new Set(tripIds).size;
}

/**
 * Trip scoped to a shop (staff pages must never cross tenants), with booked
 * count and `sellableCapacity` — its seats on sale under the boat's
 * certificate (H-20261009-certificate-caps-seats), which every seats-left reads. `capacity` stays
 * the stated number the details form edits.
 */
export async function getTripWithBooked(db: DbExecutor, shopId: string, tripId: string) {
  const rows = await db
    .select({
      trip: getTableColumns(tripsWithDeleted),
      course: courses,
      diveSite: diveSites,
      booked: count(bookings.id),
      rosterSize: tripRosterSize(tripsWithDeleted),
      rosterDivers: tripRosterDivers(tripsWithDeleted),
      rosterSnorkelers: tripRosterSnorkelers(tripsWithDeleted),
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      certifiedTotalPersons: tripBoatCertifiedTotalPersons(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
    })
    .from(tripsWithDeleted)
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
    .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, nowDate()))
    .where(
      and(
        and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id, courses.id, diveSites.id)
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // Teaching notes are private to the course instructor audience, read separately.
  const {
    courseTeachingNote: _note,
    courseTeachingNoteAt: _at,
    courseTeachingNoteDeletedAt: _deletedAt,
    courseTeachingNoteRevision: _noteRevision,
    courseTeachingNoteByPersonId: _by,
    ...publicTrip
  } = row.trip;
  return row
    ? {
        ...publicTrip,
        sellableCapacity: sellableSeats(
          row.trip.capacity,
          row.certifiedPassengers,
          row.boatCapacity,
          row.assignedCrewCount,
        ),
        boatCapacity: row.boatCapacity,
        assignedCrewCount: row.assignedCrewCount,
        // The certificate itself, for the manifest's head count.
        certifiedPassengers: row.certifiedPassengers,
        // Total persons, crew included, for the same head count.
        certifiedTotalPersons: row.certifiedTotalPersons,
        course: row.course,
        diveSite: row.diveSite,
        booked: row.booked,
        rosterSize: row.rosterSize,
        rosterDivers: row.rosterDivers,
        /** Snorkelers on the roster, for the snorkel-site line (domain review F8). */
        rosterSnorkelers: row.rosterSnorkelers,
      }
    : null;
}

/**
 * {@link getTripWithBooked}, read once per request: `/ready` reads the
 * departure for its readiness data and again for the thread's trip card, two
 * statements for one fact. Keyed on the executor, shop and trip, and outside a
 * render (an action, a route handler, a test) `cache()` calls straight
 * through, so every call there reads live. Pages only; a writer reads fresh.
 */
export const getTripWithBookedOnce = cache(getTripWithBooked);

/**
 * Primary-subtag languages this trip's current bookings actually signalled —
 * `people.locale`, only ever written from a request the diver themselves made
 * (`src/db/schema/`), never a default fallback. Feeds the quiet crew-
 * language note (`crewLanguageBriefings`): a diver who never
 * signalled a preference correctly contributes nothing to compare against.
 */
export async function bookedDiverLanguages(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<{ name: string; language: string }[]> {
  const rows = await db
    .selectDistinct({ name: peopleWithRemoved.fullName, locale: peopleWithRemoved.locale })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        eq(bookings.tripId, tripId),
        eq(bookings.shopId, shopId),
        notInArray(bookings.status, ["cancelled", "no_show"]),
        // A held seat's language is the matched record's, who may not be the
        // person aboard (dive-domain review of layer r5-4).
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName));
  // Each diver with the language they read, so the crew note can name them
  //. The codes alone are `[...new Set(languages)]`.
  return rows.flatMap((row) =>
    row.locale === null ? [] : [{ name: row.name, language: primaryLanguage(row.locale) }],
  );
}

/**
 * Languages currently represented by a departure's active, assigned crew.
 *
 * This is intentionally an aggregate public read: it names no crew member and
 * makes no promise about a particular guide. The extra active/deleted filters
 * match `listShopSpokenLanguages`, so removing a staff account also stops a
 * stale assignment advertising a language on every trip it once covered.
 */
export async function tripCrewSpokenLanguages(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({
      language: sql`jsonb_array_elements_text(${people.spokenLanguages})`.mapWith(asText),
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .innerJoin(userAccounts, eq(userAccounts.personId, people.id))
    .where(
      and(
        eq(tripAssignments.tripId, tripId),
        eq(trips.shopId, shopId),
        eq(people.shopId, shopId),
        eq(userAccounts.status, "active"),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    );
  return rows.map((row) => row.language);
}

/** One crew member a diver may be told about by name. */
export type PublicCrewMember = {
  personId: string;
  /** First name only. The surname is not part of what anybody consented to. */
  firstName: string;
  /** What they are doing on *this* boat, or null when the roster did not say. */
  tripRole: TripCrewRole | null;
  languages: SpokenLanguageTag[];
  /**
   * Away on a day this departure meets (`diverCrewWithAway`). Then the diver
   * reads the role and "to be confirmed", never the
   * name: we do not promise a person who will not be there.
   */
  away?: boolean;
};

/**
 * **The crew of one departure who have agreed to be named to divers**.
 *
 * The sibling of `tripCrewSpokenLanguages` above, and the difference between
 * them is the whole feature. That one answers *"what can this shop say to
 * me?"* and names nobody — an anonymous claim about capability, which is what
 * a shop may make about its own staff. This one answers *"who am I diving
 * with?"*, which is a fact about a person on a page anyone on the internet can
 * read, so it is filtered by `crew_public_consent_at` and returns nothing at
 * all for a shop whose staff have not switched it on. Every row here is
 * somebody's own decision.
 *
 * Same live-staff proof as its sibling — a shop's roster, alive, with an
 * active account and a staff role — because somebody taken off the team should
 * stop being introduced to divers the moment they are, not when the next
 * departure is edited.
 *
 * First names only, and never a photo: D21's boundary is role, first name and
 * languages, and the surname is not part of what a "today with" line needs.
 *
 * The name comes off `people.crew_public_name` — the string the person typed
 * beside the consent — rather than from splitting `full_name` on whitespace.
 * That split assumed the shop had typed the given name first, so a row entered
 * "Tanaka Keiko" published the surname to an indexed page, which is not what
 * anybody agreed to.
 */
export async function tripPublicCrew(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<PublicCrewMember[]> {
  return (await publicCrewByTrip(db, shopId, [tripId])).get(tripId) ?? [];
}

export async function publicCrewByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, PublicCrewMember[]>> {
  const byTrip = new Map<string, PublicCrewMember[]>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .selectDistinct({
      tripId: tripAssignments.tripId,
      personId: people.id,
      // Nothing below reads this, and it still has to be selected: this is a
      // `SELECT DISTINCT`, and Postgres refuses an ORDER BY expression that is
      // not in the select list. The ordering stays on the shop's own record so
      // it does not shuffle when somebody edits their public name.
      fullName: people.fullName,
      publicName: people.crewPublicName,
      tripRole: tripAssignments.tripRole,
      languages: people.spokenLanguages,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(people, eq(people.id, tripAssignments.personId))
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .innerJoin(userAccounts, eq(userAccounts.personId, people.id))
    .where(
      and(
        inArray(tripAssignments.tripId, [...tripIds]),
        eq(trips.shopId, shopId),
        eq(people.shopId, shopId),
        isNotNull(people.crewPublicConsentAt),
        eq(userAccounts.status, "active"),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    )
    .orderBy(asc(people.fullName));
  // A row with a stamp but no stored name cannot exist — the two are paired by
  // a check constraint on `people` — so this drops nothing in practice. It is
  // written as a filter rather than a `?? <derivation>` on purpose: falling
  // back to the old split is exactly the version-tolerance AGENTS.md refuses,
  // and it would quietly restore the surname bug for any row that reached it.
  // Dropping the member is also the safe direction if the pairing were ever
  // broken: a missing name renders one fewer person, never the wrong one.
  for (const row of rows) {
    if (row.publicName === null) continue;
    const crew = byTrip.get(row.tripId) ?? [];
    crew.push({
      personId: row.personId,
      firstName: row.publicName,
      tripRole: row.tripRole,
      languages: row.languages,
    });
    byTrip.set(row.tripId, crew);
  }
  return byTrip;
}

/**
 * One departure's title, or null — the bounded lookup a page uses when it is
 * *filtered* to a trip and has to name it.
 *
 * The Orders index reads this rather than the title on `rows[0]`, for the same
 * reason it looks a pinned diver's name up (`getShopPersonName`): a filter that
 * matches nothing still has to say what it filtered for, and a row-derived
 * title vanishes on exactly the empty screen that needed the explanation most.
 * Shop-scoped in the query, so a `?tripId=` from another tenant reads as null
 * rather than leaking a title.
 */
export async function getShopTripTitle(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ title: trips.title })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  return row?.title ?? null;
}

/**
 * The columns {@link meetingPointOfRows} reads off one departure, for a staff
 * page that states where the boat meets without loading the whole row (the manifest's plan).
 * Shop-scoped and live-only,
 * so another tenant's id or a departure off the board reads as null.
 */
export async function getTripMeetingPointFields(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<{
  meetingPointLabel: string | null;
  meetingPointAddress: string | null;
  arrivalLandmark: string | null;
  arrivalParkingNote: string | null;
} | null> {
  const [row] = await db
    .select({
      meetingPointLabel: trips.meetingPointLabel,
      meetingPointAddress: trips.meetingPointAddress,
      arrivalLandmark: trips.arrivalLandmark,
      arrivalParkingNote: trips.arrivalParkingNote,
    })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/** One dive site's diver-facing preview facts — no shop-internal fields. */
export type TripSitePeek = {
  name: string;
  description: string | null;
  /** A `dive_site_difficulty` code; the surface prints a translated label. */
  difficultyLevel: DiveSiteDifficulty | null;
  /** The shop's own depth note, shown only where no depth is recorded. */
  depthRange: string | null;
  /** The recorded range in metres; the surface prints it in the shop's unit. */
  depthMinMeters: number | null;
  maxDepthMeters: number | null;
  imageUrls: string[];
};

/**
 * Every distinct dive site a trip touches, diver-facing preview shape only —
 * the site of every ordered dive in `tripDives`, deduped by name (dive order).
 * Used by the waiver completion page to show "what you'll explore" without
 * exposing shop-internal site fields.
 */
export async function getTripDiveSitesPeek(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TripSitePeek[]> {
  const peekColumns = {
    name: diveSites.name,
    description: diveSites.description,
    difficultyLevel: diveSites.difficultyLevel,
    depthRange: diveSites.depthRange,
    depthMinMeters: diveSites.depthMinMeters,
    maxDepthMeters: diveSites.maxDepthMeters,
    imageUrls: diveSites.imageUrls,
  };
  const diveRows = await db
    .select(peekColumns)
    .from(tripDives)
    .innerJoin(diveSites, eq(diveSites.id, tripDives.diveSiteId))
    .where(and(eq(tripDives.tripId, tripId), eq(diveSites.shopId, shopId)))
    .orderBy(asc(tripDives.diveNumber));

  const seenNames = new Set<string>();
  const sites: TripSitePeek[] = [];
  for (const site of diveRows) {
    if (!seenNames.has(site.name)) {
      seenNames.add(site.name);
      sites.push(site);
    }
  }
  return sites;
}

/** Ordered dive details for a trip, scoped through the owning shop. */
export async function listTripDives(db: DbExecutor, shopId: string, tripId: string) {
  return (await listTripDivesFor(db, shopId, [tripId])).get(tripId) ?? [];
}

export async function listTripDivesFor(db: DbExecutor, shopId: string, tripIds: readonly string[]) {
  const rows = await db
    .select({ dive: tripDives, diveSite: diveSites })
    .from(tripDives)
    .innerJoin(trips, eq(trips.id, tripDives.tripId))
    .leftJoin(diveSites, eq(diveSites.id, tripDives.diveSiteId))
    .where(and(inArray(tripDives.tripId, [...tripIds]), eq(trips.shopId, shopId)))
    .orderBy(asc(tripDives.diveNumber));
  return Map.groupBy(rows, (row) => row.dive.tripId);
}

export async function listTripScheduleDays(db: DbExecutor, shopId: string, tripId: string) {
  const rows = await db
    .select({ day: tripScheduleDays })
    .from(tripScheduleDays)
    .innerJoin(trips, eq(trips.id, tripScheduleDays.tripId))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .orderBy(asc(tripScheduleDays.dayNumber));
  return rows.map((row) => row.day);
}
