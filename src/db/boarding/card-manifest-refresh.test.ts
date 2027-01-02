import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cards, peopleWithRemoved } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { restoreCard } from "@/features/certifications/card-restore";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { manifestOpenOn } from "@/test/open-manifest";
import { insertBooking, insertCard, insertPerson } from "@/test/rows";
import { deleteCard } from "./readiness";

const ctx = fileScopedShopContext();

/**
 * **A card's Delete and its Undo tell the open manifests**. Either
 * changes readiness on every departure the diver is on, and a roll call cached
 * on a crew device must not keep showing a deleted card as a cleared diver, or
 * keep blocking one that is back. Heard here as a manifest open on the diver's departure hears it.
 */
async function diverWithCard(kind: "level" | "specialty" | "nitrox") {
  const { db, shop } = ctx;
  const diver = await insertPerson(db, shop.id, {
    fullName: `Refresh ${kind}`,
    email: `refresh-${kind}@example.com`,
  });
  const [staff] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!diver || !staff) throw new Error("fixture failed");
  const card = await insertCard(
    db,
    { shopId: shop.id, personId: diver.id },
    {
      reviewedAt: nowDate(),
      reviewedByPersonId: diver.id,
      kind,
      agency: "padi",
      ...(kind === "level" ? { level: "open_water" as const } : {}),
      ...(kind === "specialty" ? { specialty: "deep" as const } : {}),
      identifier: `REFRESH-${kind}`,
      status: "verified",
    },
  );
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("expected a seeded departure");
  await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
  const manifest = await manifestOpenOn(db, shop.id, trip.id);
  return { db, shop, manifest, staffId: staff.id, cardId: card.id };
}

describe("card writes announce a manifest change", () => {
  it.each(["level", "specialty", "nitrox"] as const)(
    "announces a deleted %s card, and again when it is restored",
    async (kind) => {
      const { db, shop, manifest, staffId, cardId } = await diverWithCard(kind);

      expect(
        await deleteCard(db, {
          kind,
          shopId: shop.id,
          certificationId: cardId,
          deletedByPersonId: staffId,
        }),
      ).toBe(true);
      expect(await manifest.refreshes()).toBe(1);

      expect(
        await restoreCard(db, {
          shopId: shop.id,
          kind,
          certificationId: cardId,
          restoredByPersonId: staffId,
        }),
      ).toBe("restored");
      expect(await manifest.refreshes()).toBe(2);
      const [back] = await db
        .select({ deletedAt: cards.deletedAt })
        .from(cards)
        .where(and(eq(cards.id, cardId), eq(cards.shopId, shop.id)));
      expect(back?.deletedAt).toBeNull();
    },
  );

  it("announces nothing for a delete that matched no card", async () => {
    const { db, shop, manifest, staffId } = await diverWithCard("level");
    expect(
      await deleteCard(db, {
        kind: "level",
        shopId: shop.id,
        certificationId: "11111111-1111-4111-8111-111111111111",
        deletedByPersonId: staffId,
      }),
    ).toBe(false);
    expect(await manifest.refreshes()).toBe(0);
  });
});
