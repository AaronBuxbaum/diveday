import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { peopleWithRemoved, privatePersonPhotoUploads, shops } from "@/db/schema";
import { clearDemoSchedule, deleteDemoShopCascade } from "@/db/seed";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { DEMO_PRIVATE_PHOTO_CLEANUP_REQUIRED } from "./private-photo-demo-guard";

describePostgres("demo cleanup and photo staging", () => {
  it.each(["reset", "reap"] as const)(
    "%s refuses after an earlier stage commits",
    async (operation) => {
      const pg = await postgresTestDb();
      const [shop] = await pg.db
        .insert(shops)
        .values({
          name: "Photo demo",
          slug: `photo-demo-${operation}`,
          timezone: "UTC",
          isDemo: true,
        })
        .returning();
      if (!shop) throw new Error("shop missing");
      const [person] = await pg.db
        .insert(peopleWithRemoved)
        .values({ shopId: shop.id, fullName: "Photo Diver" })
        .returning();
      if (!person) throw new Error("person missing");
      let acquired!: () => void;
      let release!: () => void;
      const locked = new Promise<void>((resolve) => {
        acquired = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const stage = pg.connect().transaction(async (tx) => {
        await lockBoardingCertificationEvidence(tx, shop.id, "rewrite");
        await tx.insert(privatePersonPhotoUploads).values({
          shopId: shop.id,
          personId: person.id,
          url: "https://media.example.com/private-person-photos/example.jpg",
          state: "staged",
        });
        acquired();
        await held;
      });
      await locked;
      const destructive =
        operation === "reset"
          ? clearDemoSchedule(pg.connect(), shop.id)
          : deleteDemoShopCascade(pg.connect(), shop.id);
      const outcome = destructive.then(
        () => null,
        (error: unknown) => error,
      );
      try {
        await waitForLockWaiters(pg.db, 1);
      } finally {
        release();
        await stage;
      }
      expect(await outcome).toEqual(
        expect.objectContaining({ message: DEMO_PRIVATE_PHOTO_CLEANUP_REQUIRED }),
      );
      expect(
        await pg.db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, person.id)),
      ).toHaveLength(1);
      expect(
        await pg.db
          .select()
          .from(privatePersonPhotoUploads)
          .where(eq(privatePersonPhotoUploads.personId, person.id)),
      ).toHaveLength(1);
    },
  );
});
