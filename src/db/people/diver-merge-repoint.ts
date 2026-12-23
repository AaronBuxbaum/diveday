import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import type { DbExecutor } from "@/db/client";
import { movedPersonTables, singletonPersonTables } from "@/db/people/person-columns";
import { queueMediaDeletion } from "@/db/platform/media-deletions";
import { bookingCapabilities, bookings, privatePersonPhotoUploads } from "@/db/schema";
import { personPurposesThatMerge } from "@/lib/accounts/capabilities";
import { nowDate } from "@/lib/time/clock";

/**
 * One row per person by construction, so the blanket repoint below cannot move
 * them: a diver fitted at the counter under each of their two records -- an
 * ordinary way to end up with duplicates in the first place -- made
 * `update ... set person_id = survivor` raise 23505 and rolled the whole merge
 * back to `record_conflict`. The merge was then permanently impossible through
 * the UI, with nothing telling the staffer which row to delete to unblock it.
 *
 * The survivor is the record the shop chose to keep, so the survivor's row
 * wins and the source's is dropped. Both are current-state rows a staffer can
 * re-enter, not history: a fit profile is the diver's sizes today, and a
 * last-minute-list interest is a standing "tell me when a seat frees" (it is
 * handled with the other interests below, because it shares their table).
 */
const SINGLETON_PER_PERSON_TABLES = singletonPersonTables();

/**
 * Every list below is read off `person-columns.ts`, where each
 * column that references `people` has one row saying what a merge does with it.
 */
export const DIVER_HISTORY_TABLES = movedPersonTables();

export function quotedTable(identifier: string) {
  // The only callers pass names from the static person-columns registry; the
  // shape check keeps a future registry edit from ever reaching raw SQL.
  if (!/^[a-z_]+$/.test(identifier)) throw new Error(`Not a SQL identifier: ${identifier}`);
  return `"${identifier}"`;
}

/** `"column" in (ids)` over one table, as one arm of {@link holdsStaffRecord}. */
export function personRowArm(
  table: string,
  column: string,
  personIds: readonly string[],
  shopId: string | null,
) {
  // `crew_person_id` on the roll-call ledger, `person_id` everywhere else: the
  // registry row names the column, so a staff column with another name is
  // still asked about rather than queried under the wrong one.
  const ids = sql.join(
    personIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const shop = shopId ? sql` "shop_id" = ${shopId} and` : sql``;
  return sql`(select 1 from ${sql.raw(quotedTable(table))} where${shop} ${sql.raw(quotedTable(column))} in (${ids}))`;
}

async function hasPersonRow(
  db: DbExecutor,
  refused: { table: string; column: string },
  shopId: string,
  personId: string,
): Promise<boolean> {
  const result = await db.execute<Record<string, unknown>>(
    sql`${personRowArm(refused.table, refused.column, [personId], shopId)} limit 1`,
  );
  return result.rows.length > 0;
}

/** `"purpose" in (...)` over the person purposes a merge treats as `merge` says. */
export function mergePurposes(merge: "follows" | "refuse") {
  return sql.join(
    personPurposesThatMerge(merge).map((purpose) => sql`${purpose}`),
    sql`, `,
  );
}

export async function retireMergedPhoto(
  tx: DbExecutor,
  shopId: string,
  personId: string,
  url: string | null,
) {
  if (url) {
    await tx
      .update(privatePersonPhotoUploads)
      .set({ state: "retired" })
      .where(
        and(eq(privatePersonPhotoUploads.shopId, shopId), eq(privatePersonPhotoUploads.url, url)),
      );
    await queueMediaDeletion(tx, {
      shopId,
      personId,
      kind: "staff_profile",
      url,
      purgeVersions: true,
    });
  }
}

export async function makeRoomForSingletons(
  tx: DbExecutor,
  {
    shopId,
    fromPersonId,
    toPersonId,
    sourceSizesChosen,
  }: { shopId: string; fromPersonId: string; toPersonId: string; sourceSizesChosen: boolean },
) {
  for (const tableName of SINGLETON_PER_PERSON_TABLES) {
    const singleton = { table: tableName, column: "person_id" };
    const survivorHasOne = await hasPersonRow(tx, singleton, shopId, toPersonId);
    if (!survivorHasOne) continue;
    const sourceWins =
      tableName === "rental_fit_profiles" &&
      sourceSizesChosen &&
      (await hasPersonRow(tx, singleton, shopId, fromPersonId));
    await tx.execute(
      sql`delete from ${sql.raw(quotedTable(tableName))} where "shop_id" = ${shopId} and "person_id" = ${sourceWins ? toPersonId : fromPersonId}`,
    );
  }
}

export async function mergeInterests(
  tx: DbExecutor,
  {
    shopId,
    fromPersonId,
    toPersonId,
  }: { shopId: string; fromPersonId: string; toPersonId: string },
) {
  await tx.execute(
    sql`delete from "interests" where "shop_id" = ${shopId} and "person_id" = ${fromPersonId} and "scope" = 'departure' and "trip_id" in (select "trip_id" from "interests" where "shop_id" = ${shopId} and "person_id" = ${toPersonId} and "scope" = 'departure')`,
  );
  // The last-minute list is one interest per person: the source's goes. Before
  // it does, what it carries moves to the kept record's interest. Both
  // records are one person, so an
  // unsubscribe either made is that person's and stands: the kept interest takes
  // the source's `unsubscribed` close unless it is unsubscribed already. The
  // links already mailed, and the offer rows the list made, point at the
  // kept interest, so an old link still unsubscribes and still stops them.
  const survivorList = sql`(select "id" from "interests" where "shop_id" = ${shopId} and "person_id" = ${toPersonId} and "scope" = 'anytime')`;
  const sourceList = sql`(select "id" from "interests" where "shop_id" = ${shopId} and "person_id" = ${fromPersonId} and "scope" = 'anytime')`;
  await tx.execute(
    sql`update "interests" as kept set "closed_at" = gone."closed_at", "closed_as" = 'unsubscribed' from "interests" as gone where kept."id" = ${survivorList} and gone."id" = ${sourceList} and gone."closed_as" = 'unsubscribed' and kept."closed_as" is distinct from 'unsubscribed'`,
  );
  await tx.execute(
    sql`update "capabilities" set "interest_id" = ${survivorList} where "shop_id" = ${shopId} and "interest_id" = ${sourceList} and exists ${survivorList}`,
  );
  await tx.execute(
    sql`update "interests" set "parent_interest_id" = ${survivorList} where "shop_id" = ${shopId} and "parent_interest_id" = ${sourceList} and exists ${survivorList}`,
  );
  await tx.execute(
    sql`delete from "interests" where "shop_id" = ${shopId} and "person_id" = ${fromPersonId} and "scope" = 'anytime' and exists (select 1 from "interests" where "shop_id" = ${shopId} and "person_id" = ${toPersonId} and "scope" = 'anytime')`,
  );
}

export async function revokeTransferredSeatLinks(
  tx: DbExecutor,
  shopId: string,
  fromPersonId: string,
) {
  const transferredBookings = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.personId, fromPersonId)));
  if (transferredBookings.length > 0) {
    const transferredAt = nowDate();
    await tx
      .update(bookingCapabilities)
      .set({ revokedAt: transferredAt, expiresAt: transferredAt })
      .where(
        and(
          eq(bookingCapabilities.shopId, shopId),
          inArray(
            bookingCapabilities.bookingId,
            transferredBookings.map(({ id }) => id),
          ),
          isNull(bookingCapabilities.revokedAt),
        ),
      );
  }
}

export async function repointDiverHistory(
  tx: DbExecutor,
  {
    shopId,
    fromPersonId,
    toPersonId,
    seatsLeftBehind,
  }: {
    shopId: string;
    fromPersonId: string;
    toPersonId: string;
    seatsLeftBehind: readonly string[];
  },
) {
  for (const tableName of DIVER_HISTORY_TABLES) {
    if (tableName === "waiver_records" || tableName === "course_form_records") continue;
    // A seat that is already over, on a departure the kept record also
    // sits on, stays on this record (`assessMerge`). Only the
    // seat: what hangs off it (its release, order, notes) is the person's
    // and follows them like everything else.
    const leftBehind =
      tableName === "bookings" && seatsLeftBehind.length > 0
        ? sql` and "id" not in (${sql.join(
            seatsLeftBehind.map((id) => sql`${id}`),
            sql`, `,
          )})`
        : sql``;
    // Moving a card is DiveDay's act, not the deleter's: an archive that was a
    // staffer's Delete becomes a system one, so its Undo cannot put the card
    // onto the kept record (the merge's card warning reads live cards only).
    const systemArchive =
      tableName === "cards"
        ? sql`, "deletion_kind" = case when "deleted_at" is not null then 'system'::card_deletion_kind else "deletion_kind" end`
        : sql``;
    // A moved seat is a different assignment for offline observations.
    // Advance in the same write as person_id, so both pending intake and
    // already recorded offline evidence see the new boundary.
    const assignmentGeneration =
      tableName === "bookings"
        ? sql`, "offline_assignment_generation" = ${nextOfflineGeneration(sql.raw(`"offline_assignment_generation"`))}`
        : sql``;
    // Only a capability whose purpose follows a merge moves; a staff
    // credential one refused the merge above, and never reaches here.
    const followsOnly =
      tableName === "capabilities" ? sql` and "purpose" in (${mergePurposes("follows")})` : sql``;
    await tx.execute(
      sql`update ${sql.raw(quotedTable(tableName))} set "person_id" = ${toPersonId}${systemArchive}${assignmentGeneration} where "shop_id" = ${shopId} and "person_id" = ${fromPersonId}${leftBehind}${followsOnly}`,
    );
  }
}
