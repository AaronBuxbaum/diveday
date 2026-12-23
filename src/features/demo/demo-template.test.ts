import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rows } from "@/db/platform/catalog";
import { courseFormRecords, waiverRecords } from "@/db/schema";
import { recheckWaiverSeals } from "@/db/waivers/waiver-seal-checks";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { verifyCourseFormIntegrity } from "@/lib/training/course-form-integrity";
import { verifyWaiverIntegrity } from "@/lib/waivers/waiver-integrity";
import { unseededTestDb } from "@/test/db";
import { text } from "@/test/narrow";
import { mintDemoShop } from "./demo-template";

type Db = Awaited<ReturnType<typeof unseededTestDb>>;

/** One mint the way the action runs it: the copy, if one is due, is taken after it returns. */
async function mint(db: Db, phases: string[]) {
  const deferred: Promise<void>[] = [];
  const minted = await mintDemoShop(db, {
    onTiming: (phase) => phases.push(phase),
    defer: (work) => deferred.push(work()),
  });
  await Promise.all(deferred);
  return minted;
}

async function ownedByTable(db: Awaited<ReturnType<typeof unseededTestDb>>, slug: string) {
  const tables = await rows<{ name: string }>(
    db,
    sql`select table_name as name from information_schema.columns
        where table_schema = 'public' and column_name = 'shop_id' order by 1`,
  );
  const [shop] = await rows<{ id: string }>(db, sql`select id from shops where slug = ${slug}`);
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const [row] = await rows<{ n: string }>(
      db,
      sql.raw(`select count(*) as n from "${name}" where shop_id = '${shop?.id}'`),
    );
    if (Number(row?.n) > 0) counts[name] = Number(row?.n);
  }
  return { id: text(shop?.id), counts };
}

describe("mintDemoShop", () => {
  it("writes the second shop from a copy of the first, owning exactly what the first owns", async () => {
    const db = await unseededTestDb();
    const phases: string[] = [];
    const first = await mint(db, phases);
    const second = await mint(db, phases);

    // The first was built for real, the second written from its copy.
    expect(phases).toContain("mint.schedule");
    expect(phases.at(-1)).toBe("mint.clone");

    expect(second.slug).not.toBe(first.slug);
    expect(second.ownerEmail).toBe(`dana@${second.slug}.demo.invalid`);
    const a = await ownedByTable(db, first.slug);
    const b = await ownedByTable(db, second.slug);
    expect(b.counts).toEqual(a.counts);
    expect(Object.keys(b.counts).length).toBeGreaterThan(20);

    // Nothing of the first shop leaks into the second: no shared row, no old name.
    const [shared] = await rows<{ n: string }>(
      db,
      sql`select count(*) as n from people p1 join people p2 on p1.id = p2.id and p1.shop_id <> p2.shop_id`,
    );
    expect(Number(shared?.n)).toBe(0);
    const [stale] = await rows<{ n: string }>(
      db,
      sql`select count(*) as n from people where shop_id = ${b.id} and email like ${`%${first.slug}%`}`,
    );
    expect(Number(stale?.n)).toBe(0);
  });

  it("serves a third and fourth mint, each with its own cast", async () => {
    const db = await unseededTestDb();
    const slugs = new Set<string>();
    const phases: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      slugs.add((await mint(db, phases)).slug);
    }
    expect(phases.filter((phase) => phase === "mint.clone")).toHaveLength(3);
    expect(slugs.size).toBe(4);
    const [people] = await rows<{ n: string }>(
      db,
      sql`select count(distinct email) as n from user_accounts`,
    );
    expect(Number(people?.n)).toBeGreaterThanOrEqual(4 * 3);
  });

  it("seals the copy's signed releases and course forms over the copy's own ids, so none reads as changed", async () => {
    const db = await unseededTestDb();
    const phases: string[] = [];
    await mint(db, phases);
    const second = await mint(db, phases);
    expect(phases.at(-1)).toBe("mint.clone");
    const { id } = await ownedByTable(db, second.slug);

    const releases = await db.select().from(waiverRecords).where(eq(waiverRecords.shopId, id));
    const sealed = releases.filter((record) => record.integrityHash);
    expect(sealed.length).toBeGreaterThan(0);
    expect(sealed.map(verifyWaiverIntegrity).filter((state) => state !== "valid")).toEqual([]);
    expect(sealed.filter((record) => record.integrityValid !== true)).toEqual([]);

    const forms = await db.select().from(courseFormRecords).where(eq(courseFormRecords.shopId, id));
    expect(
      forms
        .filter((record) => record.integrityHash)
        .map(verifyCourseFormIntegrity)
        .filter((state) => state !== "valid"),
    ).toEqual([]);

    // The nightly check agrees: no minted demo rings it.
    const pass = await recheckWaiverSeals(db, { now: new Date(nowMs() + DAY_MS) });
    expect(pass.invalid).toBe(0);
  });
});
