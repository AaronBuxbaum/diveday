import { describe, expect, it } from "vitest";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson } from "@/test/rows";
import { arrivalElsewhere, readArrivalLookup } from "./arrival-elsewhere.store";

const ctx = fileScopedShopContext();

describe("arrivalElsewhere (fifth loop, item 12)", () => {
  it("names the person the desk typed and their next seat, wherever it sails", async () => {
    const { db, shop } = ctx;
    const now = nowDate();
    const trips = await upcomingTripsWithCounts(db, shop.id, now);
    const later = trips.at(-1);
    if (!later) throw new Error("demo needs an upcoming trip");
    const bjorn = await insertPerson(db, shop.id, {
      fullName: "Bjorn Aasen",
      email: "bjorn@example.com",
    });
    await insertBooking(db, { shopId: shop.id, tripId: later.id, personId: bjorn.id });

    const [match] = await arrivalElsewhere(db, shop.id, "Bjorn", now);
    expect(match).toMatchObject({ personId: bjorn.id, fullName: "Bjorn Aasen" });
    expect(match?.next?.tripId).toBe(later.id);
  });

  it("says nobody is booked ahead, and answers nothing for a stray letter", async () => {
    const { db, shop } = ctx;
    await insertPerson(db, shop.id, { fullName: "Quentin Zabriskie", email: "qz@example.com" });
    const [match] = await arrivalElsewhere(db, shop.id, "Zabriskie", nowDate());
    expect(match?.next).toBeNull();
    expect(await arrivalElsewhere(db, shop.id, "Z", nowDate())).toEqual([]);
  });

  it("never reads another shop's people", async () => {
    const { db } = ctx;
    expect(await arrivalElsewhere(db, crypto.randomUUID(), "Priya", nowDate())).toEqual([]);
  });
});

describe("readArrivalLookup", () => {
  it("answers a name with that diver's row and who else matches, and nothing without one", async () => {
    const { db, shop } = ctx;
    const now = nowDate();
    const found = await readArrivalLookup(db, shop.id, "Priya Sharma", now);
    expect(found.counterOpen).toBe(true);
    expect(found.rows.map((row) => row.personName)).toEqual(["Priya Sharma"]);
    expect(found.elsewhere.map((person) => person.fullName)).toEqual(["Priya Sharma"]);

    expect(await readArrivalLookup(db, shop.id, "", now)).toEqual({
      rows: [],
      counterOpen: true,
      elsewhere: [],
    });
  });
});
