import { getTableName, getViewName, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  activityEventsAllAudiences,
  checkoutsOfEitherPurpose,
  crewMarks,
  diverActivityEvents,
  fareCheckouts,
  rollCallEventsBothSubjects,
  seatMarks,
  tipCheckouts,
} from "@/db/schema";
import { unseededTestDb } from "@/test/db";

const HALF_VIEWS = [
  [fareCheckouts, checkoutsOfEitherPurpose],
  [tipCheckouts, checkoutsOfEitherPurpose],
  [seatMarks, rollCallEventsBothSubjects],
  [crewMarks, rollCallEventsBothSubjects],
  [diverActivityEvents, activityEventsAllAudiences],
] as const;

async function columnsOf(db: AppDb, relation: string): Promise<string[]> {
  const rows = await db.execute<{ column_name: string }>(
    sql`select column_name from information_schema.columns where table_schema = 'public' and table_name = ${relation} order by ordinal_position`,
  );
  return rows.rows.map((row) => row.column_name);
}

async function viewsMissingColumns(db: AppDb) {
  const drift: { view: string; table: string; missing: string[]; extra: string[] }[] = [];
  for (const [view, table] of HALF_VIEWS) {
    const viewColumns = await columnsOf(db, getViewName(view));
    const tableColumns = await columnsOf(db, getTableName(table));
    const missing = tableColumns.filter((column) => !viewColumns.includes(column));
    const extra = viewColumns.filter((column) => !tableColumns.includes(column));
    if (missing.length > 0 || extra.length > 0) {
      drift.push({ view: getViewName(view), table: getTableName(table), missing, extra });
    }
  }
  return drift;
}

describe("each half view has exactly its table's columns", () => {
  it("holds for all five views on the migrated schema", async () => {
    const db = await unseededTestDb();
    expect(await viewsMissingColumns(db)).toEqual([]);
  });

  it("names the views a column added to their table without recreating them would leave behind", async () => {
    const db = await unseededTestDb();
    await db.execute(sql`alter table roll_call_events add column probe integer`);

    expect(await viewsMissingColumns(db)).toEqual([
      { view: "seat_marks", table: "roll_call_events", missing: ["probe"], extra: [] },
      { view: "crew_marks", table: "roll_call_events", missing: ["probe"], extra: [] },
    ]);
  });
});
