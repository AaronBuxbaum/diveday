import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { recordSeedTips } from "@/db/money/tips";
import {
  boats,
  cards,
  diveSites,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  tripDives,
  tripLenses,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { demoEmail } from "@/lib/messages/simulator-email";
import { CAPTAIN_NAME } from "./cast";
import { at, nextCreatedAt } from "./clock";
import {
  historyPayments,
  insertHistoryOrders,
  insertSeatPayments,
  planHistoryInvoices,
} from "./history-money";
import {
  bookHistorySeats,
  demoTipRows,
  historyRollCall,
  insertHistoryReviews,
  planHistorySeats,
  signHistoryReleases,
  writeHistoryTrails,
} from "./history-seats";
import { LAST_YEAR_SAILINGS } from "./last-year";
import { RECENT_SAILINGS } from "./recent-sailings";
import { reviewedBy } from "./review";

/** History-only divers, disjoint from the upcoming roster; other scenarios read regulars by these names. */
export const HISTORY_DIVER_NAMES: readonly string[] = [
  "Grace Halloran",
  "Bjorn Aasen",
  "Marisol Vega",
  "Kenji Watanabe",
  "Priscilla Adeyemi",
  "Lars Petersen",
  "Yara Halabi",
  "Emmet O'Brien",
  "Sofia Marchetti",
  "Dominic Rossi",
  "Aisha Bello",
  "Henrik Nilsson",
  "Camila Rojas",
  "Tobias Berg",
  "Noor Rahman",
  "Diego Ferreira",
  // A longer trailing history — nine months of churn, not three weeks —
  // so the reporting page's older months have real regulars behind them
  // too, not just the same sixteen names on repeat.
  "Wendell Frost",
  "Marguerite Dupont",
  "Osric Bailey",
  "Anjali Krishnan",
  "Fabrizio Colombo",
  "Ottilie Falk",
  "Emeka Nnamdi",
  "Perla Jimenez",
  "Ragnar Solheim",
  "Ismene Kostas",
  "Baldur Magnusson",
  "Cosima Weber",
  "Talia Rosen",
  "Ferdinand Braun",
  "Winnie Achebe",
  "Radoslav Petrov",
  "Elowen Pascoe",
  "Anzu Yamamoto",
  "Corvin Albrecht",
  "Nkechi Eze",
  "Salome Girard",
  "Torvald Eide",
  "Beatrix Salazar",
  "Jamal Farouk",
  "Wilhelmina Kruger",
  "Ottone Ricci",
  "Marisela Ponce",
  "Callan Doherty",
  "Yolanda Marin",
  "Quintus Herrera",
  "Ines Beaumont",
  "Dashiell Moon",
];

/**
 * A trailing quarter of sailed trips with payments, waivers and invoices, derived from a counter (never clock or
 * randomness) so the frozen-clock e2e fleet renders identical history. Today's board is untouched.
 */
export async function seedHistory(
  db: DbExecutor,
  shopId: string,
  createdByPersonId: string,
): Promise<void> {
  const template = await getCurrentWaiverTemplate(db, shopId);
  if (!template) throw new Error("seed: waiver template missing before history back-fill");

  // History-only divers: a signed waiver carries forward (20260721-waiver-sign-once) and would clear today's gate.
  const historicalDivers = HISTORY_DIVER_NAMES;
  const histPeople = await db
    .insert(peopleWithRemoved)
    .values(
      historicalDivers.map((fullName, i) => ({
        shopId,
        fullName,
        email: demoEmail(fullName),
        phone: `+130555502${String(i + 20).padStart(2, "0")}`,
        createdAt: nextCreatedAt(),
      })),
    )
    .returning();
  await db
    .insert(personRoles)
    .values(histPeople.map((person) => ({ personId: person.id, role: "diver" as const })));
  await insertHistoryCards(db, shopId, histPeople, createdByPersonId);

  // The bookable pool is exactly the history-only cohort (see above): large
  // enough that a wrapping slice fills even a 12-seat boat with distinct divers,
  // and never a diver who also sits on an upcoming trip.
  const pool = histPeople.map((person) => person.id);

  // A thin year before, so Reports has a last year to compare with
  // (src/db/seed/last-year.ts).
  const tripPlan = [...RECENT_SAILINGS, ...LAST_YEAR_SAILINGS];

  const histTrips = await seedSailedTrips(db, shopId, tripPlan);

  await equipHistoryBoats(db, shopId, histTrips);

  const plans = planHistorySeats(shopId, histTrips, tripPlan, pool);
  const bookingRows = await bookHistorySeats(db, shopId, plans);

  const invoices = planHistoryInvoices(shopId, plans, bookingRows);
  await signHistoryReleases(db, { shopId, createdByPersonId, template, plans, bookingRows });
  await writeHistoryTrails(db, {
    shopId,
    createdByPersonId,
    rollCallRows: historyRollCall(shopId, createdByPersonId, histTrips, plans, bookingRows),
    plans,
    bookingRows,
  });
  await insertHistoryOrders(db, { shopId, createdByPersonId, plans, bookingRows, invoices });
  await insertSeatPayments(db, historyPayments(shopId, plans, bookingRows, invoices));

  await recordSeedTips(db, demoTipRows(shopId, plans, bookingRows));
  await insertHistoryReviews(db, shopId, plans, bookingRows);
}

/** Sailed departures and their dives, one per planned dive at the title's site. */
async function seedSailedTrips(
  db: DbExecutor,
  shopId: string,
  tripPlan: readonly {
    title: string;
    daysAgo: number;
    hour: number;
    capacity: number;
    priceCents: number;
  }[],
) {
  const where = await sailedTripPlaces(db, shopId);
  const histTrips = await db
    .insert(tripsWithDeleted)
    .values(
      tripPlan.map((plan) => ({
        shopId,
        title: plan.title,
        description: "Sailed. Kept in the log for the shop's monthly numbers.",
        startsAt: at(-plan.daysAgo, plan.hour),
        endsAt: at(-plan.daysAgo, plan.hour + 4),
        capacity: plan.capacity,
        priceCents: plan.priceCents,
        boatId: where(plan.title).boatId,
        lensId: where(plan.title).lensId,
      })),
    )
    .returning();
  await db.insert(tripDives).values(
    histTrips.flatMap((trip, index) =>
      Array.from({ length: trip.plannedDives }, (_, dive) => ({
        tripId: trip.id,
        diveNumber: dive + 1,
        diveSiteId: where(tripPlan[index]?.title ?? "").diveSiteId,
      })),
    ),
  );
  return histTrips;
}

/** Gates and crew for every history boat: captain and divemaster, one boat a day, inserted directly (no crew notices). */
async function equipHistoryBoats(
  db: DbExecutor,
  shopId: string,
  histTrips: readonly { id: string }[],
): Promise<void> {
  // Requirements, or history manifests show "Boarded" beside "Requirements not configured". Reef gates every diver meets.
  await db.insert(tripRequirements).values(
    histTrips.map((trip) => ({
      tripId: trip.id,
      shopId,
      requiresWaiver: true,
      minimumCertificationLevel: "open_water" as const,
      requiredSpecialties: [],
      requiresNitrox: false,
      requiresPayment: false,
    })),
  );
  const crewRoles = await db
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, personRoles.personId))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(personRoles.role, ["captain", "divemaster"]),
        or(ne(personRoles.role, "captain"), eq(peopleWithRemoved.fullName, CAPTAIN_NAME)),
      ),
    );
  const historyCrew = (["captain", "divemaster"] as const).flatMap((role) => {
    const holder = crewRoles.find((row) => row.role === role);
    return holder ? [{ personId: holder.personId, tripRole: role }] : [];
  });
  if (historyCrew.length === 0) return;
  await db
    .insert(tripAssignments)
    .values(
      histTrips.flatMap((trip) =>
        historyCrew.map((member) => ({ shopId: shopId, tripId: trip.id, ...member })),
      ),
    );
}

/** A sailed departure's site, hull and kind, read off its title. */
export function sailedTripShape(title: string): { site: string; kind: string; hull: string } {
  const [kindWords = "", places = ""] = title.split(" — ");
  const firstPlace = places.split(" & ")[0] ?? "";
  const site = SITE_BY_PLACE.find(([word]) => firstPlace.startsWith(word))?.[1] ?? "Molasses Reef";
  const kind = kindWords.startsWith("Night Dive")
    ? "After dark"
    : kindWords.startsWith("Wreck Trip")
      ? "Wrecks"
      : kindWords.startsWith("Reef Refresh")
        ? "First time back in a while"
        : "Easygoing reef";
  return { site, kind, hull: kind === "Wrecks" ? "Mantis II" : "Mantis I" };
}

/** The shop's own site for each place a sailed day's title names. */
const SITE_BY_PLACE: readonly (readonly [string, string])[] = [
  ["Molasses", "Molasses Reef"],
  ["French", "French Reef"],
  ["Pickles", "Pickles Reef"],
  ["Benwood", "Benwood Wreck"],
  // Elbow Reef is where the City of Washington lies.
  ["Elbow", "City of Washington"],
  ["City of Washington", "City of Washington"],
  ["Christ", "Christ of the Abyss"],
];

/** The shop's hulls, sites and kinds by name, as columns for a sailed departure. */
async function sailedTripPlaces(
  db: DbExecutor,
  shopId: string,
): Promise<
  (title: string) => { boatId: string | null; diveSiteId: string | null; lensId: string | null }
> {
  const [hulls, sites, lenses] = [
    await db.select({ id: boats.id, name: boats.name }).from(boats).where(eq(boats.shopId, shopId)),
    // Shallow sites only; a deep wreck in a title shows its refusal (`history.test.ts`).
    await db
      .select({ id: diveSites.id, name: diveSites.name })
      .from(diveSites)
      .where(and(eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt))),
    await db
      .select({ id: tripLenses.id, name: tripLenses.name })
      .from(tripLenses)
      .where(and(eq(tripLenses.shopId, shopId), isNull(tripLenses.deletedAt))),
  ];
  const idOf = (rows: { id: string; name: string }[], name: string) =>
    rows.find((row) => row.name === name)?.id ?? null;
  return (title) => {
    const shape = sailedTripShape(title);
    return {
      boatId: idOf(hulls, shape.hull),
      diveSiteId: idOf(sites, shape.site),
      lensId: idOf(lenses, shape.kind),
    };
  };
}

/** One verified level card for each of the history cohort, reviewed by the seed's staffer. */
async function insertHistoryCards(
  db: DbExecutor,
  shopId: string,
  histPeople: readonly { id: string }[],
  createdByPersonId: string,
) {
  await db.insert(cards).values(
    histPeople.map((person, i) => ({
      kind: "level" as const,
      shopId,
      personId: person.id,
      agency: i % 2 === 0 ? ("padi" as const) : ("ssi" as const),
      level: i % 3 === 0 ? ("advanced_open_water" as const) : ("open_water" as const),
      identifier: `HIST-${String(i + 1).padStart(4, "0")}`,
      status: "verified" as const,
      ...reviewedBy(createdByPersonId),
    })),
  );
}
