import { expect, it } from "vitest";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { countingShopContext } from "@/test/query-count";
import { assignCrew } from "@/test/substrate-fixtures/db/buddy-teams-test-fixtures";
import { formBuddyTeam } from "./buddy-teams";
import { diver } from "./buddy-teams.test-support";

it("holds every seat and person it is about to name, and gives up rather than wait", async () => {
  const log = await countingShopContext();
  const { uncounted: db, shop } = log;
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((row) =>
    row.title.startsWith("Two-Tank Reef — Benwood"),
  );
  if (!trip) throw new Error("demo Benwood trip missing");
  const [a, b, c] = await getTripRoster(db, shop.id, trip.id);
  const [first, second] = await listStaff(db, shop.id);
  if (!a || !b || !c || !first || !second) throw new Error("demo roster or staff missing");
  const at = { shopId: shop.id, tripId: trip.id };
  await assignCrew(db, { ...at, personId: first.person.id });
  await assignCrew(db, { ...at, personId: second.person.id });
  const held = async (members: Parameters<typeof formBuddyTeam>[1]["members"]) => {
    log.reset();
    const input = { ...at, members, recordedByPersonId: first.person.id };
    expect(await formBuddyTeam(log.db, input)).toMatchObject({ ok: true });
    return log.statements
      .filter((sql) => /for no key update/.test(sql) && /nowait/.test(sql))
      .map((sql) => ({
        from: /from "(\w+)"/.exec(sql)?.[1],
        ids: (/ in \(([^)]*)\)/.exec(sql)?.[1] ?? "").split(",").length,
      }));
  };
  const crew = (person: { id: string }) => ({ kind: "crew" as const, personId: person.id });
  expect(await held([diver(a.booking.id), diver(b.booking.id), crew(first.person)])).toEqual([
    { from: "bookings", ids: 2 },
    { from: "people", ids: 3 },
  ]);
  expect(await held([crew(first.person), crew(second.person)])).toEqual([
    { from: "people", ids: 2 },
  ]);
});
