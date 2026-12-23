import { and, eq, inArray, notInArray, type SQL } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { refuseEncounteredDockSightings } from "@/db/demo/demo-sighting-guard";
import { clearCompletedDemoPhotoObligations } from "@/db/demo/private-photo-demo-guard";
import { syncDemoStripeAccount } from "@/db/money/stripe-accounts";
import { allOf, anyOf } from "@/db/platform/conditions";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import {
  authVerifications,
  boats,
  capabilities,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  shops,
  staffShifts,
  userAccounts,
  waiverTemplates,
} from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { reusablePurposes } from "@/lib/accounts/capabilities";
import { nowDate } from "@/lib/time/clock";
import { DEFAULT_WAIVER_BODY, DEFAULT_WAIVER_TITLE } from "@/lib/waivers/waivers";
import { AT_SEA_CREW } from "./boat-at-sea";
import { staffDefs } from "./cast";
import { DEMO_SHOP_TIMEZONE, demoTodayShifts } from "./clock";
import { DEMO_BOAT_CAPACITIES, DEMO_SHOP_UNIT_COLUMNS } from "./demo-shop-defaults";
import { dressPreviewShop, undressPreviewBoats } from "./preview-day";
import { RESET_KEEPS, RESET_PERSON_SCOPED } from "./reset-keeps";
import { type SeedShape, seedDemoSchedule } from "./schedule";
import { deleteShopRows, shopTable } from "./shop-rows";

/**
 * The shifts every member of the demo cast works today (`demoTodayShifts`:
 * around today's departure, on its own local day), so the rostering surface
 * (`/shop/<slug>/staffing`) has a day to show.
 *
 * Used when `restoreMissingStableStaff` repairs a missing cast member. A new
 * demo gets its initial full rota after its departures are seeded; reset does
 * not replace existing staff shifts.
 */
async function seedStaffShifts(
  db: DbExecutor,
  shopId: string,
  cast: { id: string; fullName: string; roles: readonly string[] }[],
  { boatAtSea }: { boatAtSea: boolean },
): Promise<void> {
  if (cast.length === 0) return;
  const now = nowDate();
  await db.insert(staffShifts).values(
    cast.flatMap((person) =>
      // The boats' crew (`DEMO_DAWN_CREW_ROLES`) are on from 4:30 too; the boat
      // at sea's crew (`AT_SEA_CREW`) work her hours, when the demo has her.
      demoTodayShifts(now, DEMO_SHOP_TIMEZONE, {
        crew: person.roles.some((role) => DEMO_DAWN_CREW_ROLES.has(role)),
        atSea: boatAtSea && AT_SEA_CREW.some((member) => member.fullName === person.fullName),
      }).map(({ startsAt, endsAt }) => ({
        shopId,
        personId: person.id,
        startsAt,
        endsAt,
        // No note: a seed label ("Demo schedule") on every chip of the Crew
        // view read as a test fixture, not a shop.
        note: null,
        createdByPersonId: person.id,
      })),
    ),
  );
}

/**
 * Who crews the first-light boat (`more-trips.ts` puts the shop's captain,
 * divemaster and assistant instructor on every charter it seeds), and so whose
 * day starts at 4:30 rather than an hour before today's departure.
 */
const DEMO_DAWN_CREW_ROLES: ReadonlySet<string> = new Set([
  "captain",
  "divemaster",
  "assistant_instructor",
]);

/**
 * Restore the demo playground to its seeded state. Wipes everything a visitor
 * can touch — trips and their sessions, bookings and everything hanging off
 * them (waivers, roll call), the course catalog, cards, rental fit,
 * and every non-staff person (seeded customers plus any walk-ups the booking
 * flow created) — then re-seeds the schedule. The shop, its default waiver
 * template, staff, and their logins are deliberately left in place so the demo
 * session stays valid.
 *
 * Deletes run in the foreign-key order `deleteShopRows` derives from the
 * schema; what a reset keeps is `RESET_KEEPS` and `RESET_PERSON_SCOPED`.
 *
 * Two halves: {@link clearDemoSchedule} takes the shop down to what a reset
 * keeps, and {@link reseedClearedDemoSchedule} writes the seeded schedule back.
 * The e2e reset replays the second half from a copy instead of re-running it
 * (`src/features/demo/demo-reset-snapshot.ts`); this function, which the in-app "reset demo
 * shop" action calls against real Postgres, always runs both.
 */
export async function resetDemoSchedule(
  db: DbExecutor,
  shopId: string,
  shape: SeedShape,
): Promise<void> {
  if (!isTransactionExecutor(db)) {
    return db.transaction((tx) => resetDemoSchedule(tx, shopId, shape));
  }
  // A preview shop's hulls wear its prospect's names and its day boats its
  // prospect's times; the sample day is re-seeded under the sample names and
  // dressed again after (src/db/seed/preview-day.ts).
  await undressPreviewBoats(db, shopId);
  const cleared = await clearDemoSchedule(db, shopId);
  await reseedClearedDemoSchedule(db, shopId, cleared, shape);
  await dressPreviewShop(db, shopId);
}

/** What {@link clearDemoSchedule} read before it deleted, for the re-seed to put back. */
export type ClearedDemoSchedule = { waiverTitle: string };

/**
 * The delete half of {@link resetDemoSchedule}: every reset-owned row goes, and
 * the shop's kept rows are put back to their seeded values where a reset
 * restores them (boat paper dates, the shop's unit and alert columns).
 *
 * **It writes no reset-owned row.** Every insert lives in
 * {@link reseedClearedDemoSchedule}, so "the rows a reset owns" is exactly "the
 * rows this deletes", which is what lets the e2e snapshot capture them by
 * difference. The one insert left here is `restoreMissingStableStaff`, which
 * repairs the *kept* cast and writes nothing on a shop that has not drifted;
 * the snapshot's capture refuses a clear that inserted anything.
 */
export async function clearDemoSchedule(
  db: DbExecutor,
  shopId: string,
): Promise<ClearedDemoSchedule> {
  if (!isTransactionExecutor(db)) {
    return db.transaction((tx) => clearDemoSchedule(tx, shopId));
  }
  await clearCompletedDemoPhotoObligations(db, shopId);
  await refuseEncounteredDockSightings(db, shopId);
  const [existingWaiver] = await db
    .select({ title: waiverTemplates.title })
    .from(waiverTemplates)
    .where(eq(waiverTemplates.shopId, shopId))
    .orderBy(waiverTemplates.title, waiverTemplates.id)
    .limit(1);
  await restoreMissingStableStaff(db, shopId);
  const purge = await demoPurge(db, shopId);
  await db
    .delete(authVerifications)
    .where(inArray(authVerifications.identifier, purge.verificationIdentifiers));
  await deleteShopRows(db, shopId, (name, rows) => {
    if (name in RESET_KEEPS) return null;
    if (name === "capabilities") {
      return anyOf(
        allOf(
          eq(capabilities.shopId, shopId),
          notInArray(capabilities.purpose, keptCapabilityPurposes()),
        ),
        inArray(capabilities.personId, purge.personIds),
        inArray(capabilities.userAccountId, purge.accountIds),
      );
    }
    if (name in RESET_PERSON_SCOPED) return purgedRows(name, purge);
    return rows;
  });
  for (const [name, capacity] of Object.entries(DEMO_BOAT_CAPACITIES)) {
    await db
      .update(boats)
      .set({ capacity })
      .where(and(eq(boats.shopId, shopId), eq(boats.name, name)));
  }
  await db
    .update(boats)
    .set({
      certifiedPassengers: null,
      certifiedTotalPersons: null,
      coiExpiresOn: null,
      inspectionDueOn: null,
      registrationExpiresOn: null,
      insuranceExpiresOn: null,
    })
    .where(eq(boats.shopId, shopId));
  await db
    .update(shops)
    .set({
      reviewUrl: null,
      ...DEMO_SHOP_UNIT_COLUMNS,
      shoreAlertEmail: null,
      shoreAlertConsentAt: null,
      shoreAlertConsentByPersonId: null,
      shoreAlertConfirmedAt: null,
    })
    .where(eq(shops.id, shopId));
  return { waiverTitle: existingWaiver?.title ?? DEFAULT_WAIVER_TITLE };
}

/**
 * The insert half of {@link resetDemoSchedule}: everything a cleared shop gets
 * back. Only ever called on a shop {@link clearDemoSchedule} just cleared.
 */
async function reseedClearedDemoSchedule(
  db: DbExecutor,
  shopId: string,
  cleared: ClearedDemoSchedule,
  shape: SeedShape,
): Promise<void> {
  // The one connection the canonical demo is configured with: its Stripe
  // test-mode account, when the deployment names one (ADR
  // 20261009-demo-test-mode-payments). A minted demo is skipped.
  await syncDemoStripeAccount(db, shopId);
  // The waiver templates were replaced outright (see the clear half), under the
  // shop's own title.
  await db.insert(waiverTemplates).values({
    shopId,
    title: cleared.waiverTitle,
    version: 1,
    body: DEFAULT_WAIVER_BODY,
    createdAt: nowDate(),
  });

  // The caller names the shape: a fixture reset that asks for `lean` does not
  // recreate hundreds of historical tips and reviews; a full demo refresh asks
  // for `history`.
  await seedDemoSchedule(db, shopId, shape);
}

/**
 * Put back any member of the stable cast this shop is missing, so the re-seed
 * below can find them.
 *
 * The stable half is seeded **once**, when the shop is created, and never
 * again — which is fine for a shop minted by the code running now, and wrong
 * for the canonical demo, which was created months ago and has been carried
 * forward by migrations ever since. Every time `staffDefs` gains a member, that
 * long-lived shop is a person short of the cast the current code expects, and
 * `seedDemoSchedule` throws looking them up ("seed: relief instructor missing
 * from stable staff") — which is what took `/api/cron/demo-refresh` down to a
 * nightly 503 after DOM-M7 added Talia Okonkwo. The reset had already rolled
 * back by then, so the demo simply aged, and the only visible symptom was the
 * cron's own alarm.
 *
 * **A name is not identity here, and this is the whole subtlety.** The purge
 * above and `seedDemoSchedule` can both match the cast by name because they run
 * after it, on rows they control — but a *diver* is called whatever the booking
 * form was given, and `e2e/returning-diver.spec.ts` books a seat as "Sal
 * Moretti", the seeded captain's own name. Keyed by name, this granted that
 * diver the `captain` role, the shop then had two captains, `seedDemoSchedule`
 * rostered whichever one the role lookup returned first, and the real captain's
 * Today lost the boat they crew. A staff role handed to a customer is the
 * serious half of that; the failing lens test was only how it surfaced.
 *
 * So the key is the **address**. `people_shop_email_unique` makes it one row
 * per shop, and the seed writes `<local>@<domain>` for every member of the cast
 * — `demo.invalid` for the canonical demo, `<slug>.demo.invalid` for a minted
 * one. The domain is read off a colleague who is both still here and *actually
 * on staff*, rather than rebuilt from the shop's slug: one fewer copy of a rule
 * to drift, and a diver who books as `sal@example.com` cannot answer the
 * question, because holding a staff role is part of being asked.
 *
 * Roles are reconciled for the whole cast, not just the people this inserts: the
 * lookups that throw join through `person_roles`, so a member who is present but
 * has lost a role is the same outage with a different cause.
 *
 * No sign-in account is minted. `dev-credentials.ts` decides which staff are
 * demo personas to log in as, and someone who is crew on the boat rather than a
 * persona has never had one.
 */
const SHORE_ALERT_PURPOSES: readonly string[] = ["shore_alert_confirm", "shore_alert_stop"];

function keptCapabilityPurposes() {
  return reusablePurposes().filter((purpose) => !SHORE_ALERT_PURPOSES.includes(purpose));
}

type DemoPurge = { personIds: string[]; accountIds: string[]; verificationIdentifiers: string[] };

async function demoPurge(db: DbExecutor, shopId: string): Promise<DemoPurge> {
  const stableStaffNames = new Set<string>(staffDefs.map((s) => s.fullName));
  const staffRows = await db
    .select({ personId: personRoles.personId, fullName: peopleWithRemoved.fullName })
    .from(personRoles)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, personRoles.personId))
    .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(personRoles.role, [...STAFF_ROLES])));
  const stableStaffIds = new Set(
    staffRows.filter((r) => stableStaffNames.has(r.fullName)).map((r) => r.personId),
  );
  const shopPeople = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(eq(peopleWithRemoved.shopId, shopId));
  const personIds = shopPeople.map((p) => p.id).filter((id) => !stableStaffIds.has(id));
  const accounts = await db
    .select({ id: userAccounts.id, email: userAccounts.email })
    .from(userAccounts)
    .where(inArray(userAccounts.personId, personIds));
  return {
    personIds,
    accountIds: accounts.map((row) => row.id),
    verificationIdentifiers: [...new Set(accounts.flatMap((row) => [row.id, row.email]))],
  };
}

function purgedRows(name: string, purge: DemoPurge): SQL {
  const columns = getTableConfig(shopTable(name).table).columns;
  const ids = { person: purge.personIds, account: purge.accountIds };
  const purgedBy = Object.entries(RESET_PERSON_SCOPED[name]?.purgedBy ?? {});
  const [first, ...rest] = purgedBy.map(([columnName, kind]) => {
    const column = columns.find((candidate) => candidate.name === columnName);
    if (!column) throw new Error(`reset: ${name} has no ${columnName}`);
    return inArray(column, ids[kind]);
  });
  if (!first) throw new Error(`reset: ${name} names no column to purge by`);
  return anyOf(first, ...rest);
}

async function restoreMissingStableStaff(db: DbExecutor, shopId: string): Promise<void> {
  const castLocals = new Set<string>(staffDefs.map((s) => s.local));

  // Which address convention this shop follows, answered only by someone who
  // holds a staff role — see the note above on why a matching name, or even a
  // matching local part, is not enough on its own.
  const onStaff = await db
    .select({ email: peopleWithRemoved.email })
    .from(includingRemoved(peopleWithRemoved))
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(personRoles.role, [...STAFF_ROLES])));
  const domain = onStaff
    .map((person) => {
      const [local, host] = (person.email ?? "").split("@");
      return local !== undefined && castLocals.has(local) ? host : undefined;
    })
    .find(Boolean);
  // Not a demo shop that drifted — it is a shop with no recognisable cast at
  // all, and inventing an address for one would be a guess.
  if (!domain) return;

  const addressFor = (local: string) => `${local}@${domain}`;
  const idByAddress = new Map(
    (
      await db
        .select({ id: peopleWithRemoved.id, email: peopleWithRemoved.email })
        .from(includingRemoved(peopleWithRemoved))
        .where(eq(peopleWithRemoved.shopId, shopId))
    ).flatMap(({ id, email }) => (email ? [[email, id] as const] : [])),
  );

  const missing = staffDefs.filter((s) => !idByAddress.has(addressFor(s.local)));
  if (missing.length > 0) {
    const restored = await db
      .insert(peopleWithRemoved)
      .values(
        missing.map((s) => ({
          shopId,
          fullName: s.fullName,
          email: addressFor(s.local),
          emergencyContactName: s.emergencyContact?.[0] ?? null,
          emergencyContactPhone: s.emergencyContact?.[1] ?? null,
        })),
      )
      .returning({ id: peopleWithRemoved.id, email: peopleWithRemoved.email });
    for (const { id, email } of restored) {
      if (email) idByAddress.set(email, id);
    }
    // The same shift the stable seed gives every one of them. Without it the
    // repair leaves a person on the roster and off the rostering surface, which
    // is a different wrong answer from the one it just fixed — and the reset
    // never re-seeds shifts for staff who already have one, so this is the only
    // moment they can get theirs.
    await seedStaffShifts(
      db,
      shopId,
      restored.map((person, i) => ({
        id: person.id,
        fullName: missing[i]?.fullName ?? "",
        roles: missing[i]?.roles ?? [],
      })),
      { boatAtSea: true },
    );
  }

  const castIds = staffDefs
    .map((s) => idByAddress.get(addressFor(s.local)))
    .filter((id) => id !== undefined);
  const heldRoles = new Set(
    (
      await db
        .select({ personId: personRoles.personId, role: personRoles.role })
        .from(personRoles)
        .where(inArray(personRoles.personId, castIds))
    ).map((row) => `${row.personId}:${row.role}`),
  );
  const owedRoles = staffDefs.flatMap((s) => {
    const personId = idByAddress.get(addressFor(s.local));
    if (!personId) return [];
    return s.roles
      .filter((role) => !heldRoles.has(`${personId}:${role}`))
      .map((role) => ({ personId, role }));
  });
  if (owedRoles.length > 0) await db.insert(personRoles).values(owedRoles);
}

/** What the daily demo refresh (`src/db/demo/demo-refresh.ts`) runs from the seed. */
