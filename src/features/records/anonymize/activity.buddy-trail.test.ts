import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { buddyTeamEvents } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { createDiver } from "@/features/people/divers/store";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import { anonymizeDiver } from "@/features/records/anonymize";
import { log } from "@/lib/platform/log";
import { fileScopedShopContext } from "@/test/db";

vi.mock("@/lib/platform/log", async (original) => ({
  ...(await original<typeof import("@/lib/platform/log")>()),
  log: vi.fn(),
}));

const ctx = fileScopedShopContext();

it("replaces the erased diver's name in past buddy teams and logs how many teams that reached", async () => {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const owner = (await listStaff(db, shop.id)).find((entry) => entry.roles.includes("owner"));
  const diver = await createDiver(db, { shopId: shop.id, fullName: "Marina Kessler" });
  if (!trip || !owner || !diver) throw new Error("erasure fixture missing");
  const pairId = crypto.randomUUID();
  const team = (memberNames: string[]) => ({
    shopId: shop.id,
    tripId: trip.id,
    pairId,
    action: "formed" as const,
    memberNames,
    recordedByPersonId: owner.person.id,
    occurredAt: trip.startsAt,
  });
  await db
    .insert(buddyTeamEvents)
    .values([
      team(["Marina Kessler", "Tom Okafor"]),
      team(["Lena Fischer", "Marina Kessler"]),
      team(["Tom Okafor", "Lena Fischer"]),
    ]);

  await anonymizeDiver(db, {
    shopId: shop.id,
    personId: diver.id,
    actorPersonId: owner.person.id,
  });

  const names = await db
    .select({ memberNames: buddyTeamEvents.memberNames })
    .from(buddyTeamEvents)
    .where(eq(buddyTeamEvents.pairId, pairId));
  expect(names.map((row) => row.memberNames)).toEqual(
    expect.arrayContaining([
      [REDACTED_TEXT, "Tom Okafor"],
      ["Lena Fischer", REDACTED_TEXT],
      ["Tom Okafor", "Lena Fischer"],
    ]),
  );
  expect(log).toHaveBeenCalledWith("anonymize.fuzzy_match", "info", {
    shopId: shop.id,
    personId: diver.id,
    predicate: "buddy_team_event_name",
    matched: 2,
  });
});
