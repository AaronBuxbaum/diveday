import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { cards } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { manifestOpenOn } from "@/test/open-manifest";
import { countingShopContext } from "@/test/query-count";
import {
  insertBooking,
  insertCard,
  insertPerson,
  insertShop,
  insertStaff,
  insertTrip,
} from "@/test/rows";
import { deleteCard } from "./card-delete";
import { reviewCard, unreviewCard } from "./card-review";

const ctx = fileScopedShopContext();

async function scene(db: AppDb = ctx.db) {
  const shop = await insertShop(db);
  const trip = await insertTrip(db, shop.id);
  const staff = await insertStaff(db, shop.id, ["divemaster"]);
  const diver = await insertPerson(db, shop.id);
  await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: diver.id });
  const card = await insertCard(db, { shopId: shop.id, personId: diver.id });
  const one = { kind: "level", shopId: shop.id, certificationId: card.id } as const;
  const manifest = await manifestOpenOn(db, shop.id, trip.id);
  let heard = 0;
  const news = async () => {
    const now = await manifest.refreshes();
    const fresh = now > heard;
    heard = now;
    return fresh;
  };
  const remove = (over: Partial<Parameters<typeof deleteCard>[1]> = {}, on: AppDb = db) =>
    deleteCard(on, { ...one, deletedByPersonId: staff.id, ...over });
  const review = (over: Partial<{ reviewedByPersonId: string }> = {}) =>
    reviewCard(db, { ...one, status: "verified", reviewedByPersonId: staff.id, ...over });
  return { db, shop, staff, diver, card, one, news, remove, review };
}

it("tells an open manifest when a card on it is certified, taken back or deleted", async () => {
  const { db, diver, one, news, remove, review } = await scene();
  expect(await review({ reviewedByPersonId: diver.id })).toMatchObject({ ok: false });
  expect(await news()).toBe(false);
  const reviewed = await review();
  expect(await news()).toBe(true);
  if (!reviewed.ok || !reviewed.certification.reviewedAt) throw new Error("setup: no review");
  const { reviewedAt } = reviewed.certification;
  const early = new Date(reviewedAt.getTime() - 1);
  expect(await unreviewCard(db, { ...one, reviewedAt: early })).toMatchObject({ ok: false });
  expect(await news()).toBe(false);
  expect(await unreviewCard(db, { ...one, reviewedAt })).toEqual({ ok: true });
  expect(await news()).toBe(true);
  expect(await remove({ certificationId: crypto.randomUUID() })).toBe(false);
  expect(await news()).toBe(false);
  expect(await remove()).toBe(true);
  expect(await news()).toBe(true);
  expect(await remove()).toBe(false);
  expect(await news()).toBe(false);
});

it("holds the diver, then the boats they are on, before it deletes a card", async () => {
  const log = await countingShopContext();
  const { db, card, staff, remove } = await scene(log.uncounted);
  log.reset();
  const before = nowDate();
  expect(await remove({}, log.db)).toBe(true);
  const steps = log.statements.flatMap((sql) => {
    const held = /for no key update/.test(sql) && /from "(\w+)"/.exec(sql)?.[1];
    if (held) return [`hold ${held}`];
    return /^update "cards"/.test(sql) ? ["delete"] : [];
  });
  expect(steps).toEqual(["hold people", "hold trips", "delete"]);
  const [gone] = await db.select().from(cards).where(eq(cards.id, card.id));
  expect(gone).toMatchObject({ deletedByPersonId: staff.id, deletionKind: "staff" });
  expect(gone?.deletedAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
});

it("finds no card to certify or take back once it is deleted, or under another shop", async () => {
  const { db, one, staff, remove } = await scene();
  const missing = { ok: false, reason: "not_found" };
  const elsewhere = await insertShop(db);
  const theirs = await insertStaff(db, elsewhere.id, ["divemaster"]);
  const review = (shopId: string, reviewedByPersonId: string) =>
    reviewCard(db, { ...one, shopId, status: "verified", reviewedByPersonId });
  const takeBack = (shopId: string) => unreviewCard(db, { ...one, shopId, reviewedAt: nowDate() });
  expect(await review(elsewhere.id, theirs.id)).toEqual(missing);
  expect(await takeBack(elsewhere.id)).toEqual(missing);
  await remove();
  expect(await review(one.shopId, staff.id)).toEqual(missing);
  expect(await takeBack(one.shopId)).toEqual(missing);
});
