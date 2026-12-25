// source-read-ok: the list of functions a second shop is tried on is read from the source of `src/db`; a function missing from it would be a function nobody tries.
import { describe, expect, it } from "vitest";
import { readFunctions, takesShop, UNSEEN } from "./discover";
import { findShopAValues, LEAK_MARKER, shapeOf, stringsIn } from "./oracle";
import { argumentsFor, classify } from "./plan";

// The sweep's own parts, without a database: what discovery reads, how a
// function is classified, and what the oracle calls a leak. The database half,
// planted leaky and safe functions included, is src/db/platform/cross-shop.sweep.test.ts.

const SHOP_A_TRIP = "11111111-1111-4111-8111-111111111111";
const SHOP_A_PERSON = "22222222-2222-4222-8222-222222222222";
const fingerprint = { ids: new Set([SHOP_A_TRIP, SHOP_A_PERSON]) };

const [LINE, BLOCK, END] = ["//", "/**", "*/"];

const SOURCE = `
import type { Imported } from "./elsewhere";
type Lookup = { shopId: string; tripId: string; limit?: number };
interface Scoped { shopId: string }
interface Edit extends Scoped { bookingId: string; note?: string }
export async function positional(db: AppDb, shopId: string, tripId: string, now = new Date()) {}
export async function destructured(db: AppDb, { shopId, personId, limit = 20 }: { shopId: string; personId: string; limit?: number }) {}
export async function byShopRow(tx: AppTransaction, shop: Shop, bookingId: string) {}
export const arrow = async (db: AppDb, input: Lookup) => {};
export async function extended(db: AppDb, input: Edit) {}
export async function picked(db: AppDb, input: Omit<Lookup, "limit"> & { kind: Kind }) {}
export async function either(db: AppDb, input: { shopId: string } & ({ tripId: string } | { other: string })) {}
export async function imported(db: AppDb, input: Imported) {}
export async function partlySeen(db: AppDb, input: Imported & { shopId: string }) {}
export async function party(db: AppDb, requests: Lookup[], options: { holdUntil?: Date } = {}) {}
export async function notices(tx: AppTransaction, notices: readonly Edit[], now: Date = new Date()) {}
export async function generic(db: AppDb, requests: Array<Lookup>, more: ReadonlyArray<Scoped>) {}
type Email = string & Brand<"Email">;
export async function branded(db: AppDb, shopId: string, email: Email) {}
export async function plainList(db: AppDb, shopId: string, tripIds: string[]) {}
export async function inferred(db: AppDb, notification: Inferred) {}
export async function noShop(db: AppDb, token: string) {}
${LINE} no-shop-ok: a token names its own shop
export async function tagged(db: AppDb, token: string) {}
${BLOCK}
  Says more first.
  no-shop-ok: runs for every shop
${END}
export const taggedArrow = async (db: AppDb, id: string) => {};
${LINE} no-shop-ok:
export async function noReason(db: AppDb, token: string) {}
${LINE} no-shop-ok: stale
export async function gained(db: AppDb, shopId: string) {}
export function pure(value: number) {}
`;

const read = (source: string, readImport?: Parameters<typeof readFunctions>[1]) =>
  Object.fromEntries(readFunctions({ "sample.ts": source }, readImport).map((fn) => [fn.name, fn]));

describe("discovery reads parameter names", () => {
  const fns = read(SOURCE);

  it("reads positional names, optional by default value", () => {
    expect(fns.positional?.params).toEqual([
      { name: "db", optional: false, fields: undefined },
      { name: "shopId", optional: false, fields: undefined },
      { name: "tripId", optional: false, fields: undefined },
      { name: "now", optional: true, fields: undefined },
    ]);
  });

  it("reads a destructured options object", () => {
    expect(fns.destructured?.params[1]).toEqual({
      name: "{}",
      optional: false,
      fields: [
        { name: "shopId", optional: false },
        { name: "personId", optional: false },
        { name: "limit", optional: true },
      ],
    });
  });

  it("reads a shop row as the shop, without opening it", () => {
    expect(fns.byShopRow?.params.map((param) => param.name)).toEqual(["tx", "shop", "bookingId"]);
    expect(fns.byShopRow && takesShop(fns.byShopRow)).toBe(true);
  });

  it("reads fields through aliases, interfaces, Omit, intersections and unions", () => {
    const names = (name: string) => fns[name]?.params[1]?.fields?.map((field) => field.name);
    expect(names("arrow")).toEqual(["shopId", "tripId", "limit"]);
    expect(names("extended")).toEqual(["shopId", "bookingId", "note"]);
    expect(names("picked")).toEqual(["shopId", "tripId", "kind"]);
    expect(names("either")).toEqual(["shopId", "tripId"]);
  });

  it("reads a list of requests as its element's fields, and finds the shop inside", () => {
    expect(fns.party?.params[1]).toEqual({
      name: "requests",
      optional: false,
      each: true,
      fields: [
        { name: "shopId", optional: false },
        { name: "tripId", optional: false },
        { name: "limit", optional: true },
      ],
    });
    expect(fns.notices?.params[1]?.each).toBe(true);
    expect(fns.notices?.params[1]?.fields?.map((field) => field.name)).toEqual([
      "shopId",
      "bookingId",
      "note",
    ]);
    expect(fns.generic?.params.slice(1).map((param) => param.each)).toEqual([true, true]);
    for (const name of ["party", "notices", "generic"]) {
      expect(fns[name] && takesShop(fns[name]), name).toBe(true);
    }
    // A list of plain values is still one named value, filled whole.
    expect(fns.plainList?.params[2]).toEqual({
      name: "tripIds",
      optional: false,
      fields: undefined,
    });
    expect(fns.branded?.params[2]?.fields).toBeUndefined();
  });

  it("follows an import, and marks a type it cannot see", () => {
    expect(fns.imported?.params[1]?.fields).toBeUndefined();
    expect(fns.partlySeen?.params[1]?.fields?.map((field) => field.name)).toEqual([
      UNSEEN,
      "shopId",
    ]);
    const followed = read(SOURCE, (specifier) =>
      specifier === "./elsewhere"
        ? {
            file: "elsewhere.ts",
            text: "export type Imported = { shopId: string; seriesId: string };",
          }
        : null,
    );
    expect(followed.imported?.params[1]?.fields?.map((field) => field.name)).toEqual([
      "shopId",
      "seriesId",
    ]);
  });
});

describe("classification", () => {
  const fns = read(SOURCE);
  const fillable = new Set(["tripId", "personId", "bookingId", "limit", "now", "note"]);

  it("sweeps a function whose every required name is known", () => {
    for (const name of ["positional", "destructured", "byShopRow", "arrow", "extended", "either"]) {
      const fn = fns[name];
      if (!fn) throw new Error(`no ${name}`);
      expect(classify(fn, fillable).kind, name).toBe("swept");
    }
  });

  it("fills a list parameter with one request carrying the caller's shop", () => {
    const fn = fns.party;
    if (!fn) throw new Error("no party");
    expect(classify(fn, fillable).kind).toBe("swept");
    expect(argumentsFor(fn, { shop: { id: "shop-b" }, values: { tripId: SHOP_A_TRIP } })).toEqual([
      [{ shopId: "shop-b", tripId: SHOP_A_TRIP }],
    ]);
  });

  it("sweeps a function whose type it cannot read once its arguments are written by hand", () => {
    const fn = fns.inferred;
    if (!fn) throw new Error("no inferred");
    expect(takesShop(fn)).toBe(false);
    expect(classify(fn, fillable).kind).toBe("unclassified");
    expect(classify(fn, fillable, () => [{ shopId: "shop-b" }])).toMatchObject({ kind: "swept" });
    // Swept by hand and excused at once is a contradiction, and fails.
    const excused = { ...fn, tag: { why: "stale" } };
    expect(classify(excused, fillable, () => []).kind).toBe("staleTag");
  });

  it("names what it cannot fill, never guesses it", () => {
    const fn = fns.picked;
    if (!fn) throw new Error("no picked");
    expect(classify(fn, fillable)).toMatchObject({
      kind: "notFillable",
      missing: ["input.kind"],
    });
    const partly = fns.partlySeen;
    if (!partly) throw new Error("no partlySeen");
    expect(classify(partly, fillable)).toMatchObject({ missing: [`input.${UNSEEN}`] });
  });

  it("fails a new function that takes no shop until a tag above it says why", () => {
    const kind = (name: string) => {
      const fn = fns[name];
      if (!fn) throw new Error(`no ${name}`);
      return classify(fn, fillable);
    };
    expect(kind("noShop").kind).toBe("unclassified");
    expect(kind("noReason").kind).toBe("unclassified");
    expect(kind("tagged")).toMatchObject({ reason: "a token names its own shop" });
    expect(kind("taggedArrow").fn.tag).toEqual({ why: "runs for every shop" });
  });

  it("fails a tagged function that has since gained a shop", () => {
    const fn = fns.gained;
    if (!fn) throw new Error("no gained");
    expect(classify(fn, fillable).kind).toBe("staleTag");
  });

  it("fills each argument by name from the caller's perspective", () => {
    const fn = fns.destructured;
    if (!fn) throw new Error("no destructured");
    const shop = { id: "shop-b" };
    expect(argumentsFor(fn, { shop, values: { personId: SHOP_A_PERSON, limit: 5 } })).toEqual([
      { shopId: "shop-b", personId: SHOP_A_PERSON, limit: 5 },
    ]);
    const positional = fns.positional;
    if (!positional) throw new Error("no positional");
    expect(argumentsFor(positional, { shop, values: { tripId: SHOP_A_TRIP } })).toEqual([
      "shop-b",
      SHOP_A_TRIP,
    ]);
  });
});

describe("filling by type", () => {
  const TYPED = `
import { pgEnum } from "drizzle-orm/pg-core";
import type { Imported } from "./kinds";
const CHECKPOINTS = ["departure", "after_dive_1"] as const;
const tier = pgEnum("tier", ["bronze", "silver"]);
type Checkpoint = (typeof CHECKPOINTS)[number];
type Tier = (typeof tier.enumValues)[number];
type Status = "boarded" | "missing";
export async function literals(db: AppDb, shopId: string, status: Status, checkpoint: Checkpoint, input: { shopId: string; tier: Tier; kind: Imported }) {}
export async function scalars(db: AppDb, shopId: string, early: boolean, minutes: number, newStartsAt: Date | null, subject: string) {}
export async function rowId(db: AppDb, shopId: string, trip: { id: string; title?: string }) {}
export async function optionalTyped(db: AppDb, shopId: string, status?: Status) {}
export async function windowed(db: AppDb, shopId: string, from: Date, until: Date, at: Date) {}
export async function partial(db: AppDb, input: { shopId: string } & Partial<{ status: Status }>) {}
`;
  const kinds = (specifier: string) =>
    specifier === "./kinds"
      ? {
          file: "kinds.ts",
          text: 'const KINDS = ["note", "call"] as const;\nexport type Imported = (typeof KINDS)[number];',
        }
      : null;
  const fns = read(TYPED, kinds);

  it("fills a literal union with its first member, through aliases, lists, enums and imports", () => {
    expect(fns.literals?.params.slice(2).map((param) => param.typed)).toEqual([
      { value: "boarded" },
      { value: "departure" },
      undefined,
    ]);
    expect(fns.literals?.params[4]?.fields?.map((field) => field.typed)).toEqual([
      undefined,
      { value: "bronze" },
      { value: "note" },
    ]);
  });

  it("fills a boolean, a number and a date, never a plain string or an optional value", () => {
    expect(fns.scalars?.params.slice(2).map((param) => param.typed)).toEqual([
      { value: false },
      { value: 1 },
      { like: "now" },
      undefined,
    ]);
    expect(fns.optionalTyped?.params[2]?.typed).toBeUndefined();
    expect(fns.windowed?.params.slice(2).map((param) => param.typed)).toEqual([
      { like: "windowStart" },
      { like: "windowEnd" },
      { like: "now" },
    ]);
    expect(fns.partial?.params[1]?.fields?.[1]).toEqual({ name: "status", optional: true });
  });

  it("sweeps a typed function and calls it with the typed values", () => {
    const fn = fns.literals;
    if (!fn) throw new Error("no literals");
    expect(classify(fn, new Set()).kind).toBe("swept");
    expect(argumentsFor(fn, { shop: { id: "shop-b" }, values: {} })).toEqual([
      "shop-b",
      "boarded",
      "departure",
      { shopId: "shop-b", tier: "bronze", kind: "note" },
    ]);
    const scalars = fns.scalars;
    if (!scalars) throw new Error("no scalars");
    expect(classify(scalars, new Set())).toMatchObject({
      kind: "notFillable",
      missing: ["subject"],
    });
    const now = new Date("2031-03-01T13:00:00Z");
    expect(
      argumentsFor(scalars, { shop: { id: "shop-b" }, values: { now, subject: "x" } }),
    ).toEqual(["shop-b", false, 1, now, "x"]);
  });

  it("fills a row's id from the id named after the row", () => {
    const fn = fns.rowId;
    if (!fn) throw new Error("no rowId");
    expect(classify(fn, new Set())).toMatchObject({ missing: ["trip.id"] });
    expect(classify(fn, new Set(["tripId"])).kind).toBe("swept");
    expect(argumentsFor(fn, { shop: { id: "shop-b" }, values: { tripId: SHOP_A_TRIP } })).toEqual([
      "shop-b",
      { id: SHOP_A_TRIP },
    ]);
  });
});

describe("the oracle", () => {
  it("flags a shop A id or marker at any depth", () => {
    const leak = { trips: [{ crew: new Map([["lead", { personId: SHOP_A_PERSON }]]) }] };
    expect(findShopAValues(leak, fingerprint)).toEqual([
      { path: "trips[0].crew[lead].personId", value: SHOP_A_PERSON },
    ]);
    expect(findShopAValues({ name: `Ana Diaz ${LEAK_MARKER}12` }, fingerprint)).toHaveLength(1);
  });

  it("leaves shop B's values, nothing, and the caller's own ids alone", () => {
    expect(findShopAValues([{ id: "shop-b-trip", title: "Night dive" }], fingerprint)).toEqual([]);
    expect(findShopAValues(null, fingerprint)).toEqual([]);
    const echoed = { tripId: SHOP_A_TRIP, found: false };
    expect(findShopAValues(echoed, fingerprint, stringsIn(["shop-b", SHOP_A_TRIP]))).toEqual([]);
  });

  it("finds an id a call carries in a list, a set, a map or a key", () => {
    const hidden = [
      [SHOP_A_TRIP],
      new Set([SHOP_A_TRIP]),
      new Map([[SHOP_A_TRIP, 1]]),
      { [SHOP_A_TRIP]: 1 },
    ];
    for (const value of hidden) expect(stringsIn({ value })).toContain(SHOP_A_TRIP);
  });

  it("shapes an answer so two shops' answers differ only when their data does", () => {
    const minted = "33333333-3333-4333-8333-333333333333";
    const asA = shapeOf({ shopId: "shop-a", id: minted, count: 2 }, "shop-a", fingerprint);
    const asB = shapeOf(
      { count: 2, id: "44444444-4444-4444-8444-444444444444", shopId: "shop-b" },
      "shop-b",
      fingerprint,
    );
    expect(asA).toBe(asB);
    expect(shapeOf({ count: 3 }, "shop-a", fingerprint)).not.toBe(
      shapeOf({ count: 0 }, "shop-b", fingerprint),
    );
    expect(shapeOf([SHOP_A_TRIP], "shop-a", fingerprint)).not.toBe(
      shapeOf([], "shop-b", fingerprint),
    );
    expect(shapeOf(new Map([["at", new Date(0)]]), "shop-a", fingerprint)).toBe(
      '[["at","1970-01-01T00:00:00.000Z"]]',
    );
  });
});
