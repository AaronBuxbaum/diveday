import { sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { unseededTestDb } from "@/test/db";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import {
  asBoolean,
  asCalendarDate,
  asDecimal,
  asInstant,
  asInteger,
  asJson,
  asOneOf,
  asText,
  countWhere,
  jsonInstant,
} from "./sql-values";

const NOON = new Date("2026-06-01T12:00:00Z");
const fields = () => ({
  count: sql`count(*)`.mapWith(asInteger).as("count"),
  none: countWhere(sql`false`).as("none"),
  cents: sql`sum(250::bigint)`.mapWith(asInteger).as("cents"),
  days: sql`max('2026-06-03'::date - '2026-06-01'::date)`.mapWith(asInteger).as("days"),
  minutes: sql`sum(extract(epoch from interval '90 minutes') / 60)`.mapWith(asDecimal).as("m"),
  half: sql`percentile_cont(0.5) within group (order by 2.5)`.mapWith(asDecimal).as("half"),
  every: sql`bool_and(true)`.mapWith(asBoolean).as("every"),
  first: sql`min('2026-06-01 12:00:00+00'::timestamptz)`.mapWith(asInstant).as("first"),
  day: sql`max('2026-06-01'::date)`.mapWith(asCalendarDate).as("day"),
  kind: sql`max('seat'::text)`.mapWith(asOneOf(["order", "seat"])).as("kind"),
  windows: sql`json_agg(json_build_object('at', '2026-06-01 12:00:00+00'::timestamptz))`
    .mapWith(asJson(z.array(z.object({ at: jsonInstant }))))
    .as("windows"),
  missing: sql`max(null::timestamptz)`.mapWith(asInstant).nullable().as("missing"),
});
const DECODED = {
  count: 1,
  none: 0,
  cents: 250,
  days: 2,
  minutes: 90,
  half: 2.5,
  every: true,
  first: NOON,
  day: "2026-06-01",
  kind: "seat",
  windows: [{ at: NOON }],
  missing: null,
};

const oneRow = sql`generate_series(1, 1)`;

async function expectDecoded(db: AppDb) {
  const facts = () => db.select(fields()).from(oneRow);
  const [direct] = await facts();
  expect(direct).toEqual(DECODED);

  const inner = facts().as("inner_facts");
  const [throughSubquery] = await db.select().from(inner);
  expect(throughSubquery).toEqual(DECODED);
  const [picked] = await db.select({ at: inner.first, none: inner.missing }).from(inner);
  expect(picked).toEqual({ at: NOON, none: null });
  expectTypeOf(picked).toEqualTypeOf<{ at: Date; none: Date | null }>();

  const cte = db.$with("facts").as(facts());
  expect(await db.with(cte).select().from(cte)).toEqual([DECODED]);

  const both = unionAll(facts(), facts()).as("both_facts");
  expect(await db.select().from(both)).toEqual([DECODED, DECODED]);

  await expect(db.select({ n: sql`'many'::text`.mapWith(asInteger) }).from(oneRow)).rejects.toThrow(
    "not a whole number",
  );
  const [text] = await db.select({ email: sql`lower('A@B.C')`.mapWith(asText) }).from(oneRow);
  expect(text).toEqual({ email: "a@b.c" });
}

describe("raw SQL values on PGlite", () => {
  it("decode directly, through a subquery, a CTE and a union", async () => {
    await expectDecoded(await unseededTestDb());
  });
});

describePostgres("raw SQL values on a real server", () => {
  it("decode directly, through a subquery, a CTE and a union", async () => {
    const { db } = await postgresTestDb();
    await expectDecoded(db);
  });
});
