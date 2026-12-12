import { and, asc, eq, inArray } from "drizzle-orm";
import {
  liveShopCapability,
  mintCapability,
  openCapability,
  touchCapability,
  withdrawUnspentCapabilities,
} from "@/db/accounts/capabilities";
import { listTripsReadiness } from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import {
  boats,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripAssignments,
  trips,
} from "@/db/schema";
import { meetingWindowsByTrip, meetsOnShopDaySql } from "@/db/trips/trip-meeting-windows";
import { notRehearsal } from "@/db/trips/trips";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import { isTurnedAwaySeat } from "@/lib/boarding/manifests";
import { firstNameOf } from "@/lib/people/person-name";
import { shopDayBounds } from "@/lib/time/zoned";
import {
  type BoardPerson,
  type BoardStage,
  boardDepartureStage,
  boardNamesShown,
  boardRoster,
} from "./rules";

const PURPOSE = "dock_board" as const;

/** One departure as the board draws it. */
export type BoardDeparture = {
  id: string;
  title: string;
  /** Today's meeting: a multi-day run's window on this day, else the departure's own. */
  startsAt: Date;
  endsAt: Date;
  boatName: string | null;
  meetingPoint: string | null;
  /** The captain's first name, when the departure names one. */
  captain: string | null;
  stage: Exclude<BoardStage, "gone">;
  /** Empty once the boat has sailed or the departure is cancelled: nobody to send anywhere. */
  people: BoardPerson[];
  ready: number;
  seeDesk: number;
};

export type DockBoard = {
  shop: { name: string; slug: string; timezone: string; defaultLocale: string | null };
  departures: BoardDeparture[];
};

/**
 * The shop a board link opens, or null for a link that is not one, was
 * replaced or was turned off. Each open stamps the link's last use, so the
 * settings page can tell a screen that is on from a link nobody opened.
 */
export async function openDockBoard(
  db: AppDb,
  input: { token: string; now: Date },
): Promise<string | null> {
  const live = await openCapability(db, { purpose: PURPOSE, token: input.token, now: input.now });
  if (!live) return null;
  await touchCapability(db, { id: live.id, now: input.now });
  return live.shopId;
}

/**
 * Today's departures in the shop's own day, by meeting day so a course's day
 * two is on the wall, in clock order, each with its names and marks from the
 * same readiness pass the roll call reads and its stage from the crew's own
 * tap. Seats the desk turned away or that did not come are not on the wall; a
 * departure that is back is off it.
 */
export async function readDockBoard(
  db: AppDb,
  input: { shopId: string; now: Date },
): Promise<DockBoard | null> {
  const [shop] = await db
    .select({
      name: shops.name,
      slug: shops.slug,
      timezone: shops.timezone,
      defaultLocale: shops.defaultLocale,
    })
    .from(shops)
    .where(eq(shops.id, input.shopId))
    .limit(1);
  if (!shop) return null;
  const day = shopDayBounds(input.now, shop.timezone);
  const today = await db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      status: trips.status,
      held: trips.conditionsHold,
      boatName: boats.name,
      meetingPoint: trips.meetingPointLabel,
    })
    .from(trips)
    .leftJoin(boats, eq(boats.id, trips.boatId))
    .where(and(notRehearsal(trips), eq(trips.shopId, input.shopId), meetsOnShopDaySql(trips, day)));
  const [windows, taps] = await Promise.all([
    meetingWindowsByTrip(
      db,
      input.shopId,
      today.map((trip) => trip.id),
    ),
    latestTripStagesByTrip(
      db,
      input.shopId,
      today.map((trip) => trip.id),
    ),
  ]);
  const onBoard = today
    .map((trip) => {
      const meetingWindows = windows.get(trip.id);
      const meeting = meetingWindows?.find(
        (window) => window.startsAt >= day.from && window.startsAt < day.to,
      ) ?? { startsAt: trip.startsAt, endsAt: trip.endsAt };
      return {
        ...trip,
        meeting,
        stage: boardDepartureStage(
          {
            startsAt: trip.startsAt,
            endsAt: trip.endsAt,
            cancelled: trip.status === "cancelled",
            held: trip.held,
            tap: taps.get(trip.id) ?? null,
            meetingWindows,
            timeZone: shop.timezone,
          },
          input.now,
        ),
      };
    })
    .filter(
      (trip): trip is typeof trip & { stage: Exclude<BoardStage, "gone"> } => trip.stage !== "gone",
    )
    .sort(
      (a, b) =>
        a.meeting.startsAt.getTime() - b.meeting.startsAt.getTime() ||
        a.title.localeCompare(b.title),
    );
  const ids = onBoard.map((trip) => trip.id);
  const [captains, readiness] = await Promise.all([
    ids.length === 0
      ? Promise.resolve([])
      : db
          .select({ tripId: tripAssignments.tripId, fullName: peopleWithRemoved.fullName })
          .from(tripAssignments)
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            eq(peopleWithRemoved.id, tripAssignments.personId),
          )
          .where(and(inArray(tripAssignments.tripId, ids), eq(tripAssignments.tripRole, "captain")))
          .orderBy(asc(peopleWithRemoved.fullName)),
    listTripsReadiness(db, input.shopId, ids, input.now),
  ]);
  const captainOf = new Map<string, string>();
  for (const row of captains) {
    if (!captainOf.has(row.tripId)) captainOf.set(row.tripId, firstNameOf(row.fullName, ""));
  }
  return {
    shop,
    departures: onBoard.map((trip) => {
      const roster = boardRoster(
        boardNamesShown(trip.stage)
          ? readiness
              .filter(
                (row) =>
                  row.booking.tripId === trip.id &&
                  row.booking.status === "booked" &&
                  !isTurnedAwaySeat(row.booking),
              )
              .map((row) => ({
                id: row.booking.id,
                fullName: row.person.fullName,
                status: row.readiness.status,
              }))
          : [],
      );
      return {
        id: trip.id,
        title: trip.title,
        startsAt: trip.meeting.startsAt,
        endsAt: trip.meeting.endsAt,
        boatName: trip.boatName,
        meetingPoint: trip.meetingPoint,
        captain: captainOf.get(trip.id) || null,
        stage: trip.stage,
        ...roster,
      };
    }),
  };
}

/** The shop's board link: when it was made and last opened, or null when there is none. */
export async function dockBoardLink(db: AppDb, input: { shopId: string; now: Date }) {
  return liveShopCapability(db, { purpose: PURPOSE, shopId: input.shopId, now: input.now });
}

/**
 * A new board link, which turns off the shop's last one: the only way to see
 * a link again, since only its digest is kept. Named for the staffer who made it.
 */
export async function makeDockBoardLink(
  db: AppDb,
  input: { shopId: string; personId: string; now: Date },
): Promise<string> {
  return db.transaction(async (tx) => {
    const { token } = await mintCapability(tx, {
      purpose: PURPOSE,
      shopId: input.shopId,
      subjectId: input.personId,
      now: input.now,
    });
    return token;
  });
}

/** Turns the board off: every screen showing it stops on its next refresh. */
export async function turnOffDockBoard(db: AppDb, input: { shopId: string }): Promise<void> {
  await withdrawUnspentCapabilities(db, { purpose: PURPOSE, shopId: input.shopId });
}
