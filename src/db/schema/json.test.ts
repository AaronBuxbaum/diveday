import { eq, getTableName, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  departureBoatSafetySnapshots,
  diveSites,
  executedDives,
  people,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  shops,
  waiverRecords,
} from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { shapedJsonColumns } from "@/test/json-columns";

const lean = fileScopedShopContext();

describe("a jsonOf column", () => {
  it("throws on a write whose shape it refuses, naming the column and not the value", async () => {
    const wrong = [{ name: "Secret arch", kind: "pointOfInterest" as const, note: "", depth: 9 }];
    const write = () =>
      lean.db
        .update(diveSites)
        .set({ landmarks: wrong })
        .where(eq(diveSites.shopId, lean.shop.id))
        .returning();
    await expect(async () => write()).rejects.toThrow(/^landmarks was given .*depth/s);
    await expect(async () => write()).rejects.not.toThrow(/Secret arch/);
  });

  it("stores the value it was given, unchanged", async () => {
    const landmarks = [{ name: "Arch", kind: "pointOfInterest" as const, note: "Turn here." }];
    const [site] = await lean.db
      .insert(diveSites)
      .values({ shopId: lean.shop.id, name: "Shape", slug: "shape", landmarks })
      .returning();
    expect(site?.landmarks).toEqual(landmarks);
    expect(site?.imageUrls).toEqual([]);
  });

  it("checks the value as it is stored, so a key holding undefined is no key", async () => {
    const dive = { visibility: "20 m", current: undefined, tide: undefined };
    expect(() => executedDives.observedConditions.mapToDriverValue(dive)).not.toThrow();
    expect(() =>
      executedDives.observedConditions.mapToDriverValue({ ...dive, tide: "high" }),
    ).toThrow(/tide/);
  });

  it("never refuses crew or waiver evidence for a word or key it does not know", () => {
    const question = { id: "a", kind: "newer", prompt: "?", required: false, newer: 1 };
    const kit = { gearItemId: "g", label: "O2", kind: "newer", newer: 1 };
    const { captureContext, readinessBlockers } = rollCallEventsBothSubjects;
    const writes: [PgColumn, unknown][] = [
      [captureContext, { meetingDay: 0, newer: 1 }],
      [readinessBlockers, [{ code: "newer", params: { requiredLevel: "newer", newer: 1 } }]],
      [departureBoatSafetySnapshots.notices, [{ code: "kit_off_service", ...kit }]],
      [waiverRecords.shopAnswers, [{ ...question, answer: null }]],
      [
        waiverRecords.medicalAnswers,
        { questionnaireId: "newer", questionnaireVersion: 99, responses: { q: true }, newer: 1 },
      ],
    ];
    for (const [column, value] of writes)
      expect(column.mapToDriverValue(value), column.name).toEqual(value);
  });

  it("lets a sql expression through to the database", async () => {
    const [shop] = await lean.db
      .update(shops)
      .set({ packingList: sql`'["Towel"]'::jsonb` })
      .where(eq(shops.id, lean.shop.id))
      .returning();
    expect(shop?.packingList).toEqual(["Towel"]);
  });

  it("is checked on a test's read too, through a view as well as its table", async () => {
    await lean.db.execute(
      sql`update people set spoken_languages = '["klingon"]'::jsonb where shop_id = ${lean.shop.id}`,
    );
    for (const source of [people, peopleWithRemoved]) {
      await expect(
        lean.db
          .select({ languages: source.spokenLanguages })
          .from(source)
          .where(eq(source.shopId, lean.shop.id)),
      ).rejects.toThrow();
    }
  });
});

describe("every row the seed makes", () => {
  const history = fileScopedShopContext({ history: true });

  it("fits the shape of its jsonOf columns", async () => {
    const columns = shapedJsonColumns();
    expect(columns.length).toBeGreaterThan(20);
    const refused: string[] = [];
    let seen = 0;
    for (const { table, column } of columns) {
      const { rows } = await history.db.execute<{ value: unknown }>(
        sql`select distinct ${column} as value from ${table} where ${column} is not null`,
      );
      seen += rows.length;
      for (const { value } of rows) {
        try {
          column.mapToDriverValue(value);
        } catch (error) {
          refused.push(`${getTableName(table)}: ${error}`);
        }
      }
    }
    expect(refused).toEqual([]);
    expect(seen).toBeGreaterThan(50);
  });
});
