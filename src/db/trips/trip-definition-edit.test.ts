import { expect, it } from "vitest";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { seededShopContext } from "@/test/db";
import { countQueries } from "@/test/query-count";
import { insertTrip } from "@/test/rows";
import { editTripSection } from "./trips-record";

it("holds the new boat's certificate still until a swap is saved", async () => {
  const { db, shop } = await seededShopContext();
  const boat = await createBoat(db, { shopId: shop.id, name: "Swap target", capacity: 12 });
  const trip = await insertTrip(db, shop.id, { capacity: 6 });
  const log = countQueries(db);

  const outcome = await editTripSection(log.db, shop.id, trip.id, { boatId: boat.id });

  expect(outcome.ok).toBe(true);
  expect(
    log.statements.filter((text) =>
      /^select "certified_passengers" from "boats".* for share/.test(text),
    ),
  ).toHaveLength(1);
});
