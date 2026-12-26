import { expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { countingShopContext } from "@/test/query-count";
import { insertTrip } from "@/test/rows";
import { createChecklistItem, recordPreDepartureCheck } from "./pre-departure-check";

it("waits for an erasure under way only when the check carries a note", async () => {
  const log = await countingShopContext();
  const { uncounted, shop } = log;
  const trip = await insertTrip(uncounted, shop.id);
  const owner = (await listStaff(uncounted, shop.id)).find((row) => row.roles.includes("owner"));
  if (!owner) throw new Error("demo owner missing");
  const item = await createChecklistItem(uncounted, {
    shopId: shop.id,
    personId: owner.person.id,
    label: "Test: anchor light",
  });
  if (!item.ok) throw new Error("checklist line not written");
  const fences = async (note: string | undefined) => {
    log.reset();
    expect(
      await recordPreDepartureCheck(log.db, {
        shopId: shop.id,
        tripId: trip.id,
        checklistItemId: item.id,
        recordedByPersonId: owner.person.id,
        status: "checked",
        note,
      }),
    ).toMatchObject({ ok: true });
    return log.statements.filter((sql) => sql.includes("boarding_certification_evidence")).length;
  };
  expect(await fences("bulb replaced")).toBe(1);
  expect(await fences("  ")).toBe(0);
  expect(await fences(undefined)).toBe(0);
  expect(log.statements.some((sql) => sql.includes("lock_timeout"))).toBe(true);
});
