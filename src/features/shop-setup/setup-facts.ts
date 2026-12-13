import { and, asc, count, eq, isNull, ne, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  capabilities,
  peopleWithRemoved,
  personRoles,
  setupRequests,
  shops,
  trips,
  userAccounts,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";

/**
 * **The setup facts only the first-run checklist asks** (desk-ops-01 and -03): whether a departure
 * is on sale, the private one sign-up made when it is not, whether any diver or teammate is on
 * file, and the switching guide the shop named on its set-up request. Codes and ids only.
 */
export type ShopSetupFacts = {
  /** A live, public departure exists, past or future. */
  publicTrip: boolean;
  /** The earliest live private departure, the one sign-up made, while none is public. */
  privateTrip: { id: string; title: string } | null;
  /** Any live person who holds no staff role. */
  hasDivers: boolean;
  /** Any staff account beyond the first, invited or active. */
  teamInvited: boolean;
  /** The switching guide slug the shop's set-up request named, when it named one. */
  switchingFrom: string | null;
};

export async function readShopSetupFacts(db: AppDb, shopId: string): Promise<ShopSetupFacts> {
  const staffRole = db
    .select({ one: sql`1` })
    .from(personRoles)
    .where(and(eq(personRoles.personId, peopleWithRemoved.id), ne(personRoles.role, "diver")));
  const [firstTrip, divers, accounts, request] = await Promise.all([
    // A rehearsal is private by construction and is never a shop's first departure.
    db
      .select({ id: trips.id, title: trips.title, isPrivate: trips.isPrivate })
      .from(trips)
      .where(and(eq(trips.shopId, shopId), notRehearsal(trips)))
      .orderBy(asc(trips.isPrivate), asc(trips.startsAt), asc(trips.title), asc(trips.id))
      .limit(1),
    db
      .select({ one: sql`1` })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shopId),
          isNull(peopleWithRemoved.deletedAt),
          sql`not exists (${staffRole})`,
        ),
      )
      .limit(1),
    db
      .select({ n: count() })
      .from(userAccounts)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, userAccounts.personId))
      .where(eq(peopleWithRemoved.shopId, shopId)),
    db
      .select({ guide: setupRequests.currentSystemGuide })
      .from(capabilities)
      .innerJoin(setupRequests, eq(setupRequests.id, capabilities.setupRequestId))
      .where(and(eq(capabilities.purpose, "shop_setup"), eq(capabilities.spentByShopId, shopId)))
      .limit(1),
  ]);
  const trip = firstTrip[0];
  return {
    publicTrip: trip !== undefined && !trip.isPrivate,
    privateTrip: trip?.isPrivate ? { id: trip.id, title: trip.title } : null,
    hasDivers: divers.length > 0,
    teamInvited: (accounts[0]?.n ?? 0) > 1,
    switchingFrom: request[0]?.guide ?? null,
  };
}

/** The owner hid the first-run checklist: Today stops drawing it for everyone at this shop. */
export async function markShopSetupHidden(db: AppDb, shopId: string, now: Date = nowDate()) {
  await db.update(shops).set({ setupHiddenAt: now }).where(eq(shops.id, shopId));
}
