import { describe, expect, it } from "vitest";
import { swappableCalls } from "./check-id-params.mjs";

const found = (source, file) =>
  swappableCalls(source, file).map(({ name, ids, count }) => ({ name, ids, count }));
const THREE = "db: AppDb, shopId: string, tripId: string, bookingId: string";
const three = [{ name: "read", ids: 3, count: 4 }];

describe("swappableCalls", () => {
  it.each([
    ["a declaration", `export async function read(${THREE}) {}`],
    ["an arrow", `export const read = async (${THREE}) => {};`],
    ["a function inside a wrapper", `export const read = cache(async (${THREE}) => {});`],
    ["a named export list", `function read(${THREE}) {}\nexport { read };`],
    ["an export under another name", `function read(${THREE}) {}\nexport { read as load };`],
    ["a default export", `export default function read(${THREE}) {}`],
    ["a default export by name", `const read = (${THREE}) => {};\nexport default read;`],
  ])("refuses three ids in a row in %s", (_, source) => {
    expect(found(source)).toEqual(three);
  });

  it.each([
    ["nullable", "a: Db, shopId: string, tripId: string | null, bookingId: string | undefined"],
    ["optional", "a: Db, shopId: string, tripId: string, bookingId?: string"],
    ["defaulted", 'a: Db, shopId: string, tripId: string, bookingId = "none"'],
    ["called id", "a: Db, shopId: string, tripId: string, id: string"],
  ])("counts an id that is %s", (_, params) => {
    expect(found(`export function read(${params}) {}`)).toEqual(three);
  });

  it("refuses six arguments of any type, and says where", () => {
    const source =
      "\nexport function read(a: A, b: B, c: C, d: D, e = nowDate(), { f }: F = {}) {}";
    expect(swappableCalls(source)).toEqual([{ name: "read", ids: 0, count: 6, line: 2 }]);
  });

  it("reads a component file", () => {
    expect(found(`export const read = (${THREE}) => <p>{tripId}</p>;`, "a.tsx")).toEqual(three);
  });

  it.each([
    ["two ids", "export function read(db: AppDb, shopId: string, tripId: string) {}"],
    [
      "ids another type keeps apart",
      "export function read(db: AppDb, shopId: string, tripId: string, now: Date, bookingId: string) {}",
    ],
    [
      "ids of their own types",
      "export function read(shopId: ShopId, tripId: TripId, bookingId: BookingId) {}",
    ],
    [
      "text that is not an id",
      "export function read(locale: string, currency: string, title: string) {}",
    ],
    ["lists of ids", "export function read(shopIds: string[], a: string[], b: string[]) {}"],
    [
      "one named object",
      "export function read(db: AppDb, { shopId, tripId, bookingId }: { shopId: string; tripId: string; bookingId: string }) {}",
    ],
    ["a function the module keeps to itself", `function read(${THREE}) {}`],
    ["a re-export", 'export { read } from "./reads";\nexport * from "./more";'],
    ["a type", `export type Read = (${THREE}) => void;`],
  ])("leaves %s alone", (_, source) => {
    expect(found(source)).toEqual([]);
  });

  it("refuses to pass a file it cannot parse", () => {
    expect(() => swappableCalls("export function (", "broken.ts")).toThrow("broken.ts");
  });
});
