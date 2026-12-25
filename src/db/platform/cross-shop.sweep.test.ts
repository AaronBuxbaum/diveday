// source-read-ok: which functions exist, and which parameters they take, is read from the source of `src/db`, so a new one fails here before anyone writes a test; each is then really called.
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { diveSites, tripDives, tripsWithDeleted } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getDiveSiteTemplateUpdate } from "@/db/sites/dive-site-template-updates";
import {
  countGlobalDiveSiteTemplates,
  getGlobalDiveSiteTemplate,
  listGlobalDiveSiteTemplates,
} from "@/db/sites/dive-site-templates";
import { availableSiteSlug } from "@/db/sites/dive-sites";
import { mustExist } from "@/lib/platform/must-exist";
import { appDb } from "@/test/app-db";
import { areaOf, sweepArea } from "@/test/cross-shop/area";
import {
  dbModuleSources,
  importReader,
  publicFolderFunctions,
  readFunctions,
  takesDb,
  writtenTags,
} from "@/test/cross-shop/discover";
import { buildTwoShops, FILLABLE_NAMES, type TwoShops } from "@/test/cross-shop/fixture";
import { HAND_FILLED } from "@/test/cross-shop/hand-filled";
import { findShopAValues } from "@/test/cross-shop/oracle";
import { argumentsFor } from "@/test/cross-shop/plan";
import { call, refused, type Scene, scene, signedForCaller } from "@/test/cross-shop/scene";
import { SCENES } from "@/test/cross-shop/scenes/all";
import { leaked, sweepCall } from "@/test/cross-shop/sweep";
import { fileScopedShopContext } from "@/test/db";
import { text } from "@/test/narrow";
import { insertTrip } from "@/test/rows";

/**
 * **The cross-shop sweep** (ADR 20261122-cross-shop-sweep).
 *
 * Shop A is the seeded demo shop with its history; shop B is minted beside it.
 * Every exported `src/db` function that takes a shop is called as shop B with
 * shop A's ids, in a savepoint that is rolled back, and fails the sweep if its
 * answer holds a primary key of A's or a `LEAK-A-` marker, or if A's rows
 * changed or were locked, or if shop B is left a row whose foreign key points at one of A's.
 * Each is also called as shop A, so the sweep is seen to find A's data
 * when it is meant to. A function that takes no shop carries `no-shop-ok: <why>`
 * above it; one that is neither fails here.
 */

vi.mock("@/lib/messages/notifications/web-push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messages/notifications/web-push")>()),
  sendWebPush: async () => ({ status: "sent" }),
}));

const ROOT = process.cwd();
const ownTrip = z.object({ shopId: z.string(), tripId: z.string() });
let shops: TwoShops | undefined;
const ctx = fileScopedShopContext({
  history: true,
  committedBeforeTests: async (db) => {
    shops = await db.transaction((transaction) => buildTwoShops(appDb(transaction)));
  },
});

const sources = dbModuleSources(ROOT);
const functions = publicFolderFunctions(ROOT, readFunctions(sources, importReader(ROOT))).filter(
  takesDb,
);
const areas = [...new Set(functions.map(areaOf))].sort();

type Callable = (db: AppDb, ...args: unknown[]) => unknown;

/**
 * Five planted functions: one reads across shops, one writes, one hands shop B a
 * row tied to shop A's trip, one only locks shop A's trip, and one is safe.
 */
const CANARY_SOURCE = `
export async function leakyRead(db: AppDb, shopId: string, tripId: string) {}
export async function leakyWrite(db: AppDb, input: { shopId: string; tripId: string }) {}
export async function leakyLink(db: AppDb, shopId: string, siteId: string) {}
export async function leakyLock(db: AppDb, shopId: string, tripId: string) {}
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
    const own = await insertTrip(db, text(shopId), {
      title: "Planted by shop B",
      startsAt: new Date("2031-03-01T13:00:00Z"),
      endsAt: new Date("2031-03-01T17:00:00Z"),
      capacity: 4,
    });
    await db.insert(tripDives).values({ tripId: own.id, diveNumber: 1, diveSiteId: text(siteId) });
  },
  leakyLock: async (db, _shopId, tripId) => {
    await db
      .select()
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, text(tripId)))
      .for("update");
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

const builtShops = () => mustExist(shops, "the two shops");

describe("the cross-shop sweep", () => {
  it("has a scene list for every folder and a function under every tag", () => {
    expect(areas.filter((area) => !SCENES.has(area))).toEqual([]);
    expect([...SCENES.keys()].filter((area) => !areas.includes(area))).toEqual([]);
    expect(writtenTags(sources)).toBe(functions.filter((fn) => fn.tag).length);
  });

  it("catches the planted leaks and passes the planted safe read", async () => {
    quiet();
    const fixture = builtShops();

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
        args: argumentsFor(fn, fixture.asB),
        watchLocks: true,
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
    const lock = await canary("leakyLock");
    expect(lock.answer, "a lock alone says nothing back").toBe("nothing");
    expect(leaked(lock), "a cross-shop lock is caught").toBe(true);
    const safe = await canary("safeRead");
    expect(leaked(safe), "a scoped read passes").toBe(false);
  });

  it("hands shop B what shop A signed, and sees a function that trusts it", async () => {
    quiet();
    const trusting = functions.filter(({ name }) => name === "getShopBySlug");
    const report = (signs: boolean) =>
      sweepArea(ctx.db, {
        root: ROOT,
        functions: trusting,
        fixture: builtShops(),
        scenes: [
          scene(
            async () => {},
            ({ shop }) => {
              const asked = call(getShopBySlug, shop.slug);
              return [signs ? signedForCaller(shop.slug, asked) : asked];
            },
          ),
        ],
        handFills: new Map(),
      });
    expect((await report(false)).leaks).toEqual([]);
    expect((await report(true)).leaks).toEqual([expect.stringContaining("getShopBySlug")]);
  });

  it("finds nothing of another shop's in the shared site catalog", async () => {
    quiet();
    const fixture = builtShops();
    const list = await listGlobalDiveSiteTemplates(ctx.db, { limit: 1000, reader: fixture.b });
    expect(list.templates.length).toBeGreaterThan(0);
    const slug = mustExist(list.templates[0], "a catalog site").template.slug;
    const siteOfA = mustExist(
      (await ctx.db.select().from(diveSites).where(eq(diveSites.id, fixture.shopA.siteId)))[0],
      "shop A's site",
    );
    const found = mustExist(
      await getGlobalDiveSiteTemplate(ctx.db, slug, fixture.b),
      "that catalog site by its slug",
    );
    const answers = [list, found, await getGlobalDiveSiteTemplate(ctx.db, siteOfA.name, fixture.b)];
    expect(findShopAValues(answers, fixture.fingerprint)).toEqual([]);
  });

  it("names a function nobody calls, one whose call proves nothing or hides an id from shop B, and one with no tag", async () => {
    quiet();
    const plan = (names: string[], scenes: readonly Scene[]) =>
      sweepArea(ctx.db, {
        root: ROOT,
        functions: functions
          .filter((fn) => names.includes(fn.name))
          .map((fn) => ({ ...fn, tag: undefined })),
        fixture: builtShops(),
        scenes,
        handFills: new Map(),
      });
    const alone = await plan(["setShopReviewUrl", "getGlobalDiveSiteTemplate"], []);
    expect(alone.uncalled).toEqual([expect.stringContaining("setShopReviewUrl")]);
    expect(alone.untagged).toEqual([expect.stringContaining("getGlobalDiveSiteTemplate")]);

    const idle = await plan(
      ["availableSiteSlug", "getDiveSiteTemplateUpdate"],
      [
        scene(
          async () => {},
          ({ shopId }) => [
            call(availableSiteSlug, shopId, "Nowhere at all"),
            refused("never said", availableSiteSlug, shopId, "Nowhere at all"),
            call(countGlobalDiveSiteTemplates),
            call(getDiveSiteTemplateUpdate, shopId, crypto.randomUUID()),
          ],
        ),
      ],
    );
    expect(idle.uncalled).toEqual([]);
    expect(idle.unproven).toEqual([
      expect.stringContaining("the same as shop B gets"),
      expect.stringContaining('not refused with "never said"'),
      expect.stringContaining("getDiveSiteTemplateUpdate"),
    ]);
    expect(idle.noIdsOfA).toEqual([expect.stringContaining("getDiveSiteTemplateUpdate")]);
    expect(idle.notInArea).toHaveLength(1);

    const hiding = await plan(
      ["getDiveSiteTemplateUpdate"],
      [
        scene(
          async () => {},
          ({ shopId }, _, a) => {
            const siteId = shopId === a.shopId ? a.siteId : crypto.randomUUID();
            const asked = call(getDiveSiteTemplateUpdate, shopId, siteId);
            return [asked, signedForCaller("not in the call", asked)];
          },
        ),
      ],
    );
    expect(hiding.withheld).toEqual([
      expect.stringContaining("getDiveSiteTemplateUpdate"),
      expect.stringContaining("getDiveSiteTemplateUpdate"),
    ]);
  });

  it.each(areas)(
    "calls every function in src/db/%s as shop B with shop A's ids, and proves each reaches shop A's rows as shop A",
    async (area) => {
      quiet();
      const report = await sweepArea(ctx.db, {
        root: ROOT,
        functions: functions.filter((fn) => areaOf(fn) === area),
        fixture: builtShops(),
        scenes: SCENES.get(area) ?? [],
        handFills: HAND_FILLED,
      });
      expect(report).toEqual({
        leaks: [],
        uncalled: [],
        unproven: [],
        untagged: [],
        staleTags: [],
        notInArea: [],
        calledTwice: [],
        noIdsOfA: [],
        withheld: [],
      });
    },
  );
});
