import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createCard, deleteCard } from "@/db/boarding/readiness";
import { activityEvents } from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import { readinessFixturesFor } from "@/test/substrate-fixtures/db/readiness-test-fixtures";
import { restoreCard } from "./card-restore";

const ctx = fileScopedShopContext();
const { readinessContext } = readinessFixturesFor(ctx);

it("leaves a card-restored line on the diver's record naming who brought it back", async () => {
  const { db, shop, rosterEntry, staffId } = await readinessContext();
  const card = await createCard(db, {
    kind: "level",
    shopId: shop.id,
    personId: rosterEntry.person.id,
    agency: "padi",
    level: "rescue",
    identifier: "PADI-RESTORE-LINE",
  });
  if (!card) throw new Error("expected certification to insert");
  await deleteCard(db, {
    kind: "level",
    shopId: shop.id,
    certificationId: card.id,
    deletedByPersonId: staffId,
  });
  const lines = () =>
    db
      .select({
        actor: activityEvents.actorPersonId,
        params: activityEvents.params,
      })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.subjectPersonId, rosterEntry.person.id),
          eq(activityEvents.code, "card_restored"),
        ),
      );
  expect(await lines()).toEqual([]);
  expect(
    await restoreCard(db, {
      shopId: shop.id,
      kind: "level",
      certificationId: card.id,
      restoredByPersonId: staffId,
    }),
  ).toBe("restored");
  expect(await lines()).toEqual([
    {
      actor: staffId,
      params: expect.objectContaining({ cardType: "level", diver: rosterEntry.person.fullName }),
    },
  ]);
});
