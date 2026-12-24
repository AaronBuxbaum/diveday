import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { unseededTestDb } from "@/test/db";
import { insertCourse, insertShop } from "@/test/rows";

/**
 * **Deleting a person probes every foreign key that names people**, and one with no index
 * leading on any of its columns is probed by scanning the table, every shop's rows. People are
 * hard-deleted in two places: a demo shop's cascade (`deleteDemoShopCascade`) and
 * `discardUnusedBuyer` on a refused public checkout. Erasure anonymizes, so it never gets here.
 *
 * - Every people foreign key has an index leading on one of its columns. A column that only
 *   records who did something needs none: it is written once, read with its row, and its index
 *   would tax every write. Its name says so ({@link SAYS_WHO_DID_IT}).
 * - {@link MUST_FIND_THE_PERSON} are the tables that grow with every shop's activity, and each keeps an
 *   index that finds the person: leading on the column, or on the shop and then the column.
 */
const SAYS_WHO_DID_IT = /_by_person_id$|[._](?:actor|author)_person_id$/;

const MUST_FIND_THE_PERSON = [
  "activity_events.actor_person_id",
  "activity_events.subject_person_id",
  "bookings.person_id",
  "cards.person_id",
  "executed_dives.recorded_by_person_id",
  "inbound_messages.person_id",
  "orders.person_id",
  "roll_call_events.crew_person_id",
  "roll_call_events.recorded_by_person_id",
  "staff_replies.person_id",
  "trip_change_events.actor_person_id",
  "today_read_marks.person_id",
  "trip_help_requests.helper_person_id",
  "waiver_records.person_id",
];

type PeopleForeignKey = { column: string; person_served: boolean; any_leads: boolean };

async function peopleForeignKeys(db: AppDb): Promise<PeopleForeignKey[]> {
  const { rows } = await db.execute<PeopleForeignKey>(sql`
    select c.conrelid::regclass::text || '.' || a.attname as column,
           exists (select 1 from pg_index i
                    where i.indrelid = c.conrelid
                      and (i.indkey[0] = a.attnum
                        or (i.indkey[0] = any(c.conkey) and i.indkey[1] = a.attnum))) as person_served,
           exists (select 1 from pg_index i
                    where i.indrelid = c.conrelid and i.indkey[0] = any(c.conkey)) as any_leads
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
     where c.contype = 'f'
       and c.confrelid = 'people'::regclass
       and a.attname <> 'shop_id'
     order by 1
  `);
  return rows;
}

describe("foreign keys to people", () => {
  it("keep an index that finds the person on every high-volume table", async () => {
    const keys = await peopleForeignKeys(await unseededTestDb());
    const served = new Set(keys.filter((key) => key.person_served).map((key) => key.column));
    expect(MUST_FIND_THE_PERSON.filter((column) => !served.has(column))).toEqual([]);
  });

  it("each have an index to be probed by, unless the column says who did something", async () => {
    const keys = await peopleForeignKeys(await unseededTestDb());
    expect(keys.length).toBeGreaterThan(100);
    const scanned = keys.filter((key) => !key.any_leads && !SAYS_WHO_DID_IT.test(key.column));
    expect(
      scanned.map((key) => key.column),
      "add an index leading on the column, or name it for who did it (`…_by_person_id`)",
    ).toEqual([]);
  });
});

describe("course prices", () => {
  it.each([["priceCents"], ["eLearningPriceCents"], ["privatePriceCents"]] as const)(
    "refuse a negative %s, as trip prices do",
    async (column) => {
      const db = await unseededTestDb();
      const shop = await insertShop(db, {
        name: "Price Reef",
        slug: "price-reef",
        timezone: "UTC",
      });
      const course = {
        shopId: shop.id,
        title: `Open Water ${column}`,
        slug: `ow-${column.toLowerCase()}`,
      };
      await expect(insertCourse(db, { ...course, [column]: -1 })).rejects.toMatchObject({
        cause: expect.objectContaining({ code: "23514" }),
      });
      await insertCourse(db, { ...course, [column]: 0 });
    },
  );
});
