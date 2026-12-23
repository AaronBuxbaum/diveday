import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { cache } from "react";
import type { DbExecutor } from "@/db/client";
import { people, personRoles, shops, tripAssignments, trips, userAccounts } from "@/db/schema";
import {
  can,
  canEmergencyReadMedicalAlert,
  canReadMedicalAlert,
  isStaff,
  type Permission,
  type PermissionList,
  type Role,
} from "@/lib/accounts/authz";
import { rolesMayActOnKind, type TodayActionKind } from "@/lib/day/today-kinds";
import { type EmergencyReadWindow, emergencyReadWindow } from "@/lib/safety/medical-alert";
import { nowDate } from "@/lib/time/clock";

/**
 * The account-and-roles half shared by both functions below: given a person
 * row already confirmed to exist and not be deleted, is their account active,
 * and if so, what do their live `person_roles` say. Neither `userAccounts`
 * nor `personRoles` carries its own `shop_id` — both are keyed by `personId`
 * alone — so this half needs no shop scoping of its own; only *finding* the
 * person row (each caller's own first query) differs between the two.
 */
async function activeStaffRolesFor(db: DbExecutor, personId: string): Promise<Role[] | null> {
  const [account] = await db
    .select({ status: userAccounts.status })
    .from(userAccounts)
    .where(eq(userAccounts.personId, personId))
    .limit(1);
  if (account?.status !== "active") return null;

  const roleRows = await db
    .select({ role: personRoles.role })
    .from(personRoles)
    .where(eq(personRoles.personId, personId));
  return roleRows.map((row) => row.role);
}

/**
 * The signed-in person's *live* staff roles, re-read from the database, or
 * `null` when they are not an active staff member of this shop right now — a
 * deleted person or a non-active account. The H-20260724-staff-role-reach role gates check against
 * this rather than the roles baked into the JWT at sign-in, so a demoted,
 * disabled, or deleted staff member loses a gated surface immediately instead
 * of at their next sign-in.
 *
 * **Shop-scoped on purpose.** Every caller already has an established,
 * verified shop context, so requiring `people.shop_id` to match the caller's
 * own `shopId` is exactly the tenant-isolation check that stops a person from
 * one shop being asked about under another's id. A caller with no shop yet
 * resolved wants `loadActiveStaffRolesByPerson` below instead.
 *
 * This direct read is deliberately uncached. Authorization decisions such as
 * import/export/report gates must not reuse a request-render cache entry. Keep
 * the person, account, and role queries in this order so the shop-scoped live
 * person and fresh active-account/role checks remain intact.
 */
export async function readActiveStaffRoles(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<Role[] | null> {
  const [person] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
    .limit(1);
  if (!person) return null;
  return activeStaffRolesFor(db, personId);
}

/**
 * The same live check as `loadActiveStaffRoles`, without the shop scope —
 * for `requireStaffSession()` (`src/features/accounts/session.ts`), the one
 * caller that runs *before* any shop has been resolved from the session's
 * own claim. A person row belongs to exactly one shop for its whole life
 * (`people.shop_id` is never reassigned), so scoping by `personId` alone is
 * unambiguous — and it deliberately does not check the session's *claimed*
 * `shopId` against anything: if that claim itself has gone stale (the shop
 * it named was deleted, or never matched to begin with), that is
 * `requireShopSurface`'s own tenant assert to catch and 404 on, not a
 * reason for this check to say the account is inactive.
 */
async function readActiveStaffRolesByPerson(
  db: DbExecutor,
  personId: string,
): Promise<Role[] | null> {
  const [person] = await db
    .select({ id: people.id })
    .from(people)
    .where(eq(people.id, personId))
    .limit(1);
  if (!person) return null;
  return activeStaffRolesFor(db, personId);
}

/**
 * Memoized per request with React's `cache()`:
 * the staff gate, the shell and every `canPerson` gate on a page asked this
 * same question of the same connection, two to three statements a time, up
 * to seven times in one trip-page render. Keyed on the executor's identity as
 * well as the ids, so a transaction handle never shares an answer with the
 * pool; outside a render (an action, a route handler, a test) `cache()` calls
 * straight through and every call reads live, as before.
 */
export const loadActiveStaffRoles = cache(readActiveStaffRoles);

/**
 * The live staff person's id for a shop-scoped recorder or attestor, or null.
 * A result requires a person in this shop who is not soft-deleted, has an
 * active account, and currently holds a staff role. Pass the caller's own
 * `DbExecutor` so transaction callers keep the same executor and query order;
 * this delegates to `loadActiveStaffRoles` without changing its cache behavior.
 */
export async function requireActiveStaffId(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<string | null> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return roles && isStaff(roles) ? personId : null;
}

/** {@link loadActiveStaffRoles}'s person-scoped sibling, memoized the same way. */
export const loadActiveStaffRolesByPerson = cache(readActiveStaffRolesByPerson);

/**
 * The permissions a packet or a bulk export answers on: it can take several reads to assemble, so
 * the account and roles are re-read without React's request cache before anything is disclosed.
 */
const READ_UNCACHED: ReadonlySet<Permission> = new Set<Permission>([
  "exportShopData",
  "importShopData",
  "viewShopReports",
  "printMedicalAlerts",
]);

/**
 * Live DB-checked: does this person hold the permission (every one, given a list) right now?
 * Read from `person_roles`, never the session's cached roles, so a demoted, disabled or deleted
 * staff member loses it on their next request.
 */
export async function canPerson(
  db: DbExecutor,
  shopId: string,
  personId: string,
  permission: Permission | PermissionList,
): Promise<boolean> {
  const asked: readonly Permission[] = typeof permission === "string" ? [permission] : permission;
  const roles = asked.some((each) => READ_UNCACHED.has(each))
    ? await readActiveStaffRoles(db, shopId, personId)
    : await loadActiveStaffRoles(db, shopId, personId);
  return roles !== null && asked.every((each) => can(roles, each));
}

/**
 * Live DB-checked: may this person act on a Today row of this kind (its
 * `KIND_AUDIENCE`)? What Today hides from a role, the action behind it refuses,
 * read from the database, never from the session's cached roles.
 */
export async function canPersonActOnKind(
  db: DbExecutor,
  shopId: string,
  personId: string,
  kind: TodayActionKind,
): Promise<boolean> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return roles !== null && rolesMayActOnKind(kind, roles);
}

/**
 * The live check behind the **text of a medical alert for the crew** on one
 * departure's manifest and roll call (`canReadMedicalAlert`):
 * live roles, and whether **a live owner or manager of this shop** put this
 * person on that departure's crew (`trip_assignments`, shop-scoped through
 * the live trip). Anyone who can configure trips can write a roster, so an
 * assignment counts only through who made it: not one the person wrote for
 * themselves, not one that names nobody, and not one another instructor made
 * (security review 2, M-1). The assigner's roles are read live, so a manager
 * demoted, disabled or removed since stops vouching for what they assigned.
 * The owner and a manager read it however they got on the roster. A crew
 * member taken off the boat this morning loses the text online with the
 * assignment (a copy saved for offline drops it at the next refresh, or
 * keeps it until it expires at sea, H-20261023-medical-alert-for-the). The caller still confirms the
 * diver is booked on `tripId`.
 */
export async function canPersonReadMedicalAlertOnTrip(
  db: DbExecutor,
  { shopId, personId, tripId }: { shopId: string; personId: string; tripId: string },
): Promise<boolean> {
  return (await tripsPersonReadsMedicalAlertsOn(db, { shopId, personId, tripIds: [tripId] })).has(
    tripId,
  );
}

export async function tripsPersonReadsMedicalAlertsOn(
  db: DbExecutor,
  { shopId, personId, tripIds }: { shopId: string; personId: string; tripIds: readonly string[] },
): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  if (roles === null) return new Set();
  if (canReadMedicalAlert(roles, { crewsDiversDeparture: false })) return new Set(tripIds);
  const assigned = await db
    .select({ tripId: tripAssignments.tripId, assignedBy: tripAssignments.assignedByPersonId })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(
      and(
        inArray(tripAssignments.tripId, [...tripIds]),
        eq(tripAssignments.personId, personId),
        isNotNull(tripAssignments.assignedByPersonId),
        ne(tripAssignments.assignedByPersonId, tripAssignments.personId),
        eq(trips.shopId, shopId),
      ),
    );
  const assignerIds = [...new Set(assigned.flatMap(({ assignedBy }) => assignedBy ?? []))];
  if (assignerIds.length === 0) return new Set();
  const assignerRoles = await db
    .select({ personId: people.id, role: personRoles.role })
    .from(people)
    .innerJoin(userAccounts, eq(userAccounts.personId, people.id))
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        inArray(people.id, assignerIds),
        eq(userAccounts.status, "active"),
      ),
    );
  const rolesOf = Map.groupBy(assignerRoles, (row) => row.personId);
  const admitted = assigned.filter(({ assignedBy }) => {
    const theirs = assignedBy ? rolesOf.get(assignedBy)?.map(({ role }) => role) : undefined;
    return canReadMedicalAlert(roles, {
      crewsDiversDeparture: canReadMedicalAlert(theirs, { crewsDiversDeparture: false }),
    });
  });
  return new Set(admitted.map((row) => row.tripId));
}

/**
 * The same check with no departure in hand (the signed record page): only the
 * roles that read it everywhere, the owner and a manager.
 */
export async function canPersonReadMedicalAlert(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return roles !== null && canReadMedicalAlert(roles, { crewsDiversDeparture: false });
}

/**
 * **Where one staffer stands for "Emergency: show the alert" on one
 * departure** (`canEmergencyReadMedicalAlert`): `refused` unless
 * they are an active staffer of this shop (live roles) and the departure is
 * a live one of this shop; otherwise the departure's `emergencyReadWindow`
 * in the shop's zone, from the clock (`nowDate()`, never the device's).
 *
 * `open` is the only answer that reads the words. The manifest offers the
 * button while it is `not_yet` too, so a tab opened the night before still
 * has it at sea, and the server answers again on the confirm. The caller
 * still confirms the diver is booked on `tripId`, and offers it only where
 * `canPersonReadMedicalAlertOnTrip` refused.
 */
export async function emergencyMedicalAlertStanding(
  db: DbExecutor,
  {
    shopId,
    personId,
    tripId,
    now = nowDate(),
  }: { shopId: string; personId: string; tripId: string; now?: Date },
): Promise<EmergencyReadWindow | "refused"> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  if (roles === null) return "refused";
  const [departure] = await db
    .select({ startsAt: trips.startsAt, endsAt: trips.endsAt, timezone: shops.timezone })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!departure) return "refused";
  // Someone the rule would never admit, even on the day, hears nothing about the window.
  if (!canEmergencyReadMedicalAlert(roles, { window: "open" })) return "refused";
  return emergencyReadWindow(departure, departure.timezone, now);
}
