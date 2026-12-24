// source-read-ok: there when the rule was set
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { tripDives, tripsWithDeleted } from "@/db/schema";
import { mustExist } from "@/lib/platform/must-exist";
import {
  type DbFunction,
  dbModuleSources,
  importReader,
  publicFolderFunctions,
  readFunctions,
} from "@/test/cross-shop/discover";
import { buildTwoShops, FILLABLE_NAMES, type TwoShops } from "@/test/cross-shop/fixture";
import { HAND_FILLED } from "@/test/cross-shop/hand-filled";
import { NOT_SHOP_SCOPED, NOT_SHOP_SCOPED_ENTRIES } from "@/test/cross-shop/not-shop-scoped";
import { classifyAll, functionKey, type Verdict } from "@/test/cross-shop/plan";
import { type CallOutcome, leaked, sweepCall } from "@/test/cross-shop/sweep";
import { fileScopedShopContext } from "@/test/db";
import { record, text } from "@/test/narrow";

/**
 * **The cross-shop sweep** (ADR 20261122-cross-shop-sweep).
 *
 * Shop A is the seeded demo shop with its history; shop B is minted beside it.
 * Every exported `src/db` function that takes a shop is called as shop B with
 * shop A's ids, in a savepoint that is rolled back, and fails the sweep if its
 * answer holds a primary key of A's or a `LEAK-A-` marker, or if A's rows
 * changed, or if shop B is left a row whose foreign key points at one of A's.
 * Each is also called as shop A, so the sweep is seen to find A's data
 * when it is meant to. A function that takes no shop is named, with a reason,
 * in `src/test/cross-shop/not-shop-scoped.ts`; one that is neither fails here.
 */

const ROOT = process.cwd();
const COVERAGE_FILE = path.join(ROOT, "scripts/cross-shop-coverage.json");
const ctx = fileScopedShopContext({ history: true });

const functions = publicFolderFunctions(
  ROOT,
  readFunctions(dbModuleSources(ROOT), importReader(ROOT)),
);
const verdicts = classifyAll(functions, FILLABLE_NAMES, NOT_SHOP_SCOPED, HAND_FILLED);
const of = <K extends Verdict["kind"]>(kind: K) =>
  verdicts.filter((verdict): verdict is Extract<Verdict, { kind: K }> => verdict.kind === kind);

const bankedCoverage = z.object({ notFillable: z.number(), unproven: z.number() });
const ownTrip = z.object({ shopId: z.string(), tripId: z.string() });

function banked() {
  return bankedCoverage.parse(JSON.parse(readFileSync(COVERAGE_FILE, "utf8")));
}

function notFillableTable(): string {
  return of("notFillable")
    .map((verdict) => `| ${functionKey(verdict.fn)} | ${verdict.missing.join(", ")} |`)
    .join("\n");
}

type Callable = (db: AppDb, ...args: unknown[]) => unknown;

async function implementation(fn: DbFunction): Promise<Callable> {
  const call = record(await import(path.join(ROOT, "src/db", fn.file)))[fn.name];
  if (typeof call !== "function") throw new Error(`${functionKey(fn)} is not exported at run time`);
  return (db, ...args) => Reflect.apply(call, undefined, [db, ...args]);
}

/**
 * Four planted functions: one reads across shops, one writes across shops, one
 * hands shop B a row tied to shop A's trip, and one is safe.
 */
const CANARY_SOURCE = `
export async function leakyRead(db: AppDb, shopId: string, tripId: string) {}
export async function leakyWrite(db: AppDb, input: { shopId: string; tripId: string }) {}
export async function leakyLink(db: AppDb, shopId: string, siteId: string) {}
export async function safeRead(db: AppDb, { shopId, tripId }: { shopId: string; tripId: string }) {}
`;
const CANARIES: Record<string, Callable> = {
  leakyRead: (db, _shopId, tripId) =>
    db
      .select()
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, text(tripId))),
  leakyWrite: async (db, input) => {
    await db
      .update(tripsWithDeleted)
      .set({ title: "Renamed by shop B" })
      .where(eq(tripsWithDeleted.id, ownTrip.parse(input).tripId));
  },
  leakyLink: async (db, shopId, siteId) => {
    const [own] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: text(shopId),
        title: "Planted by shop B",
        startsAt: new Date("2031-03-01T13:00:00Z"),
        endsAt: new Date("2031-03-01T17:00:00Z"),
        capacity: 4,
      })
      .returning({ id: tripsWithDeleted.id });
    if (!own) throw new Error("canary trip insert returned no row");
    await db.insert(tripDives).values({ tripId: own.id, diveNumber: 1, diveSiteId: text(siteId) });
  },
  safeRead: (db, input) => {
    const { shopId, tripId } = ownTrip.parse(input);
    return db
      .select()
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, tripId))
      .then((rows) => rows.filter((row) => row.shopId === shopId));
  },
};

function quiet() {
  vi.stubGlobal("fetch", () => Promise.reject(new Error("cross-shop sweep: no network")));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => {
    error.mockRestore();
    warn.mockRestore();
    vi.unstubAllGlobals();
  });
}

function describeLeak(outcome: CallOutcome): string {
  const found = outcome.evidence.map((evidence) => `${evidence.path} = ${evidence.value}`);
  const changed = outcome.changed.map((table) => `changed shop A's ${table}`);
  const linked = outcome.linked.map((link) => `left shop B a row pointing at shop A (${link})`);
  return `${outcome.key}: ${[...found, ...changed, ...linked].join("; ")}`;
}

describe("the cross-shop sweep", () => {
  it("classifies every exported database function: swept, not shop-scoped by design, or not fillable yet", () => {
    const unclassified = of("unclassified").map((verdict) => functionKey(verdict.fn));
    expect(
      unclassified,
      "takes no shop and is not in src/test/cross-shop/not-shop-scoped.ts: give it a shop, or add it there with the reason it needs none",
    ).toEqual([]);

    const stale = of("staleAllowlist").map((verdict) => functionKey(verdict.fn));
    expect(stale, "takes a shop now: remove it from not-shop-scoped.ts").toEqual([]);

    const known = new Set(functions.map(functionKey));
    const unknownByHand = [...HAND_FILLED.keys()].filter((key) => !known.has(key));
    expect(unknownByHand, "named in hand-filled.ts but not an exported src/db function").toEqual(
      [],
    );
    const missing = NOT_SHOP_SCOPED_ENTRIES.filter((key) => !known.has(key));
    expect(missing, "named in not-shop-scoped.ts but not an exported src/db function").toEqual([]);
    const twice = NOT_SHOP_SCOPED_ENTRIES.filter(
      (key, i) => NOT_SHOP_SCOPED_ENTRIES.indexOf(key) !== i,
    );
    expect(twice, "named twice in not-shop-scoped.ts").toEqual([]);

    const notFillable = of("notFillable").length;
    const bankedNotFillable = banked().notFillable;
    const report =
      `cross-shop sweep: swept ${of("swept").length} of ${verdicts.length} database functions; ` +
      `${of("notShopScoped").length} take no shop by design; ${notFillable} not fillable yet (banked ${bankedNotFillable}).\n` +
      `| Not fillable yet | Parameters the sweep cannot fill |\n| --- | --- |\n${notFillableTable()}`;
    console.info(report);
    expect(
      notFillable,
      `More functions the sweep cannot fill than banked in scripts/cross-shop-coverage.json. ` +
        `Teach the sweep the new parameter names (FILLABLE_NAMES and the fixture in src/test/cross-shop/fixture.ts).`,
    ).toBeLessThanOrEqual(bankedNotFillable);
    expect(
      notFillable,
      `The sweep fills more than banked: set "notFillable" to ${notFillable} in scripts/cross-shop-coverage.json.`,
    ).toBe(bankedNotFillable);
  });

  it("calls every swept function as shop B with shop A's ids, and nothing of shop A's comes back or changes", async () => {
    quiet();
    const fixture: TwoShops = await buildTwoShops(ctx.db);

    // The fixture has a value of shop A's for every name the sweep fills.
    expect(
      [...FILLABLE_NAMES].filter((name) => !(name in fixture.asB.values)),
      "no value in the fixture for these names",
    ).toEqual([]);
    expect(fixture.markers).toBeGreaterThan(0);

    // The oracle is not blind: planted functions are judged as they should be.
    const canaries = readFunctions({ "canary.ts": CANARY_SOURCE });
    const canary = async (name: string) => {
      const fn = mustExist(
        canaries.find((candidate) => candidate.name === name),
        `the planted function ${name}`,
      );
      return sweepCall(ctx.db, {
        fixture,
        fn,
        call: CANARIES[name],
        perspective: fixture.asB,
      });
    };
    const read = await canary("leakyRead");
    expect(read.evidence.length, "a cross-shop read is caught").toBeGreaterThan(0);
    const write = await canary("leakyWrite");
    expect(write.changed, "a cross-shop write is caught").toEqual(["trips"]);
    expect(write.linked, "a write to shop A's own row is not a link").toEqual([]);
    expect(fixture.watchedLinks, "the link check watches foreign keys").toBeGreaterThan(0);
    const link = await canary("leakyLink");
    expect(link.error, "the planted link was written").toBeUndefined();
    expect(link.linked, "a row of shop B's pointing at shop A's dive site is caught").toEqual([
      "trip_dives.dive_site_id -> dive_sites",
    ]);
    expect(await fixture.changedTables(ctx.db), "every call is rolled back").toEqual([]);
    expect(await fixture.crossLinks(ctx.db), "every link is rolled back").toEqual([]);
    const safe = await canary("safeRead");
    expect(leaked(safe), "a scoped read passes").toBe(false);

    const leaks: string[] = [];
    const brokenByHand: string[] = [];
    const unproven: string[] = [];
    let sawShopA = 0;
    for (const { fn, handFilled } of of("swept")) {
      const call = await implementation(fn);
      const asB = await sweepCall(ctx.db, {
        fixture,
        fn,
        call,
        perspective: fixture.asB,
        handFilled,
      });
      if (leaked(asB)) leaks.push(describeLeak(asB));
      const asA = await sweepCall(ctx.db, {
        fixture,
        fn,
        call,
        perspective: fixture.asA,
        handFilled,
      });
      if (asA.evidence.length > 0) sawShopA++;
      if (asA.evidence.length === 0 && asA.changed.length === 0 && asA.shape === asB.shape) {
        unproven.push(`| ${asA.key} | ${asA.error ?? asA.answer} |`);
      }
      // A throw passes the sweep, so a hand-written call that only throws
      // would be a function nobody checked: as shop A it has to run.
      if (handFilled && asA.answer === "threw") brokenByHand.push(`${asA.key}: ${asA.error}`);
    }
    console.info(
      `cross-shop sweep: ${of("swept").length} functions called as shop B; ${sawShopA} returned shop A's data when called as shop A; ` +
        `${unproven.length} neither returned nor changed shop A's data as shop A (banked ${banked().unproven}).\n` +
        `| Unproven as shop A | Answer |\n| --- | --- |\n${unproven.join("\n")}`,
    );
    expect(sawShopA, "called as shop A, the sweep must see shop A's data").toBeGreaterThan(0);
    expect(
      leaks,
      "shop A's data reached shop B, or shop B was left a row tied to shop A's",
    ).toEqual([]);
    expect(
      unproven.length,
      "More swept functions than banked reach nothing of shop A's when called as shop A, so their pass as shop B proves nothing: " +
        "give the sweep a value that reaches shop A's rows (FILLABLE_NAMES and the fixture), or write the call in hand-filled.ts.",
    ).toBeLessThanOrEqual(banked().unproven);
    expect(
      unproven.length,
      `Fewer swept functions reach nothing as shop A than banked: set "unproven" to ${unproven.length} in scripts/cross-shop-coverage.json.`,
    ).toBe(banked().unproven);
    expect(
      brokenByHand,
      "a call written in hand-filled.ts threw as shop A, so it checks nothing: fix its arguments",
    ).toEqual([]);
  });
});
