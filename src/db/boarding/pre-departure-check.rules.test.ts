import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { preDepartureCheckEvents, preDepartureChecklistItems } from "@/db/schema";
import { PRE_DEPARTURE_CHECK_RETRACTION_SUPERSEDED } from "@/lib/boarding/pre-departure-check";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { manifestOpenOn } from "@/test/open-manifest";
import { insertShop, insertStaff, insertTrip } from "@/test/rows";
import {
  createChecklistItem,
  deleteChecklistItem,
  latestPreDepartureChecksForTrip,
  listChecklistItems,
  listChecklistItemsAsOf,
  listChecklistItemsForTrip,
  recordPreDepartureCheck,
  reorderChecklistItems,
} from "./pre-departure-check";

const ctx = fileScopedShopContext();
const minute = 60_000;

async function newShop(slug: string) {
  const { db } = ctx;
  const shop = await insertShop(db, { slug });
  const owner = await insertStaff(db, shop.id, ["owner"], { fullName: `Owner ${slug}` });
  const trip = await insertTrip(db, shop.id);
  const by = { shopId: shop.id, personId: owner.id };
  const line = async (label: string) => {
    const made = await createChecklistItem(db, { ...by, label });
    if (!made.ok) throw new Error("setup: expected a line");
    return made.id;
  };
  const labels = async (list = listChecklistItems(db, shop.id)) =>
    (await list).map((item) => item.label);
  return { db, shop, owner, trip, by, line, labels };
}

async function scene() {
  const shop = await newShop("dock-a");
  const item = await shop.line("Oxygen aboard");
  const now = nowDate();
  const base = {
    shopId: shop.shop.id,
    tripId: shop.trip.id,
    checklistItemId: item,
    recordedByPersonId: shop.owner.id,
  };
  const live = (over: Partial<Parameters<typeof recordPreDepartureCheck>[1]> = {}) =>
    recordPreDepartureCheck(shop.db, { ...base, status: "checked", ...over });
  const offline = (over: Partial<Parameters<typeof recordPreDepartureCheck>[1]> = {}) =>
    live({
      source: "offline",
      clientEventId: crypto.randomUUID(),
      offlineSnapshotSavedAt: new Date(now.getTime() - 60 * minute),
      occurredAt: now,
      ...over,
    });
  const standing = async (asOf?: Date) =>
    (await latestPreDepartureChecksForTrip(shop.db, shop.shop.id, shop.trip.id, asOf)).get(item);
  const ago = (minutes: number) => new Date(now.getTime() - minutes * minute);
  return { ...shop, item, now, ago, live, offline, standing };
}

describe("a shop's own list", () => {
  it("numbers the first line from the top, and a new one after the last line still listed", async () => {
    const { db, by, line, shop } = await newShop("dock-a");
    const first = await line("  Radio  ");
    const second = await line("Flares");
    expect(await listChecklistItems(db, shop.id)).toEqual([
      { id: first, label: "Radio", sortOrder: 0 },
      { id: second, label: "Flares", sortOrder: 1 },
    ]);
    await deleteChecklistItem(db, { ...by, itemId: second });
    const again = await line("Flares");
    expect(await listChecklistItems(db, shop.id)).toEqual([
      { id: first, label: "Radio", sortOrder: 0 },
      { id: again, label: "Flares", sortOrder: 1 },
    ]);
    await deleteChecklistItem(db, { ...by, itemId: first });
    const last = await line("Horn");
    expect(await listChecklistItems(db, shop.id)).toEqual([
      { id: again, label: "Flares", sortOrder: 1 },
      { id: last, label: "Horn", sortOrder: 2 },
    ]);
    const [gone] = await db
      .select({
        by: preDepartureChecklistItems.deletedByPersonId,
        at: preDepartureChecklistItems.deletedAt,
      })
      .from(preDepartureChecklistItems)
      .where(eq(preDepartureChecklistItems.id, second));
    expect(gone).toEqual({ by: by.personId, at: expect.any(Date) });
  });

  it("stays the shop's own: another shop cannot see, move, delete or check its lines", async () => {
    const a = await scene();
    const b = await newShop("dock-b");
    await a.line("Radio");
    const mine = await b.line("Oxygen aboard");
    const before = await listChecklistItems(a.db, a.shop.id);
    const ids = before.map((item) => item.id).reverse();
    await reorderChecklistItems(a.db, { ...b.by, orderedIds: ids });
    await deleteChecklistItem(a.db, { ...b.by, itemId: a.item });
    expect(await listChecklistItems(a.db, a.shop.id)).toEqual(before);
    expect(await b.labels()).toEqual(["Oxygen aboard"]);
    expect(await b.labels(listChecklistItemsForTrip(b.db, b.shop.id, a.trip.id))).toEqual([
      "Oxygen aboard",
    ]);
    expect(await b.labels(listChecklistItemsAsOf(b.db, b.shop.id, nowDate()))).toEqual([
      "Oxygen aboard",
    ]);
    expect(await a.live({ checklistItemId: mine })).toEqual({
      ok: false,
      reason: "item_unavailable",
    });
    expect(await a.live({ tripId: b.trip.id })).toEqual({ ok: false, reason: "trip_unavailable" });
    expect(await a.live()).toMatchObject({ ok: true });
    expect((await latestPreDepartureChecksForTrip(a.db, b.shop.id, a.trip.id)).size).toBe(0);
    expect((await latestPreDepartureChecksForTrip(a.db, a.shop.id, b.trip.id)).size).toBe(0);
  });

  it("breaks a tie by when a line was made, then by its label, on every list", async () => {
    const { db, shop, trip, by, line, labels } = await newShop("dock-a");
    const made = nowDate();
    const set = async (label: string, createdAt: Date) =>
      db
        .update(preDepartureChecklistItems)
        .set({ sortOrder: 4, createdAt })
        .where(eq(preDepartureChecklistItems.id, await line(label)));
    await set("Radio", made);
    await set("Flares", made);
    await set("Vests", new Date(made.getTime() - minute));
    await line("Horn");
    const last = await line("Anchor");
    await reorderChecklistItems(db, { ...by, orderedIds: [last] });
    const order = ["Anchor", "Vests", "Flares", "Radio", "Horn"];
    expect(await labels()).toEqual(order);
    expect(await labels(listChecklistItemsForTrip(db, shop.id, trip.id))).toEqual(order);
    expect(await labels(listChecklistItemsAsOf(db, shop.id, nowDate()))).toEqual(order);
  });

  it("reads as it stood: a line made later is not on it, one deleted later still is", async () => {
    const { db, shop, line, labels } = await newShop("dock-a");
    const at = nowDate();
    const stamp = async (label: string, made: number, deleted: number | null) =>
      db
        .update(preDepartureChecklistItems)
        .set({
          createdAt: new Date(at.getTime() + made),
          deletedAt: deleted === null ? null : new Date(at.getTime() + deleted),
        })
        .where(eq(preDepartureChecklistItems.id, await line(label)));
    await stamp("Standing", -minute, null);
    await stamp("Made that instant", 0, null);
    await stamp("Made later", 1, null);
    await stamp("Deleted later", -minute, 1);
    await stamp("Deleted that instant", -minute, 0);
    expect((await labels(listChecklistItemsAsOf(db, shop.id, at))).sort()).toEqual([
      "Deleted later",
      "Made that instant",
      "Standing",
    ]);
  });
});

describe("where a line stands", () => {
  it("says who checked it, when and their note, and as it stood at an earlier time", async () => {
    const { item, ago, live, standing } = await scene();
    await live({ occurredAt: ago(30), note: "  full bottle " });
    await live({ occurredAt: ago(20), status: "cleared" });
    await live({ occurredAt: ago(10) });
    const said = { checklistItemId: item, state: "checked", recordedByName: "Owner dock-a" };
    expect(await standing()).toEqual({ ...said, occurredAt: ago(10), note: null });
    expect(await standing(ago(30))).toEqual({ ...said, occurredAt: ago(30), note: "full bottle" });
    expect(await standing(ago(20))).toBeUndefined();
    expect(await standing(ago(31))).toBeUndefined();
  });

  it("takes the later row when two taps share an instant", async () => {
    const { now, live, standing } = await scene();
    await live({ occurredAt: now });
    await live({ occurredAt: now, status: "cleared" });
    expect(await standing()).toBeUndefined();
    await live({ occurredAt: now });
    expect(await standing()).toMatchObject({ state: "checked" });
  });

  it("refuses a check on a line the shop deleted", async () => {
    const { db, by, item, live } = await scene();
    await deleteChecklistItem(db, { ...by, itemId: item });
    expect(await live()).toEqual({ ok: false, reason: "item_unavailable" });
  });
});

describe("an offline tap", () => {
  it("lands on a line already checked at the same instant, and not under a newer one", async () => {
    const { now, ago, live, offline } = await scene();
    await live({ occurredAt: now });
    expect(await offline({ occurredAt: ago(1) })).toEqual({
      ok: false,
      reason: "newer_event_exists",
    });
    expect(await offline()).toMatchObject({ ok: true });
  });

  it("weighs only its own line on its own trip", async () => {
    const { db, shop, now, ago, line, live, offline } = await scene();
    const other = await line("Radio");
    const second = await insertTrip(db, shop.id);
    await live({ checklistItemId: other, occurredAt: now });
    await live({ tripId: second.id, occurredAt: now });
    expect(await offline({ occurredAt: ago(1) })).toMatchObject({ ok: true });
  });

  it("takes back the check it names while that is the newest, however its id is spelled", async () => {
    const { shop, trip, ago, offline, standing } = await scene();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    await offline({ clientEventId: first, occurredAt: ago(3) });
    await offline({ clientEventId: second, occurredAt: ago(2) });
    const takeBack = (retractsClientEventId: string | undefined, minutes: number) =>
      offline({ status: "cleared", retractsClientEventId, occurredAt: ago(minutes) });
    expect(await takeBack(first, 1)).toEqual({
      ok: false,
      reason: PRE_DEPARTURE_CHECK_RETRACTION_SUPERSEDED,
    });
    expect(warned).toHaveBeenCalledTimes(1);
    const [said] = warned.mock.calls[0] ?? [];
    expect(String(said)).toContain("manifest.pre_departure_check_retraction_superseded");
    expect(String(said)).toContain(shop.id);
    expect(String(said)).toContain(trip.id);
    expect(await standing()).toMatchObject({ occurredAt: ago(2) });
    expect(await takeBack(second.toUpperCase(), 1)).toMatchObject({ ok: true });
    expect(await standing()).toBeUndefined();
    await offline({ occurredAt: ago(1) });
    expect(await takeBack(undefined, 0)).toMatchObject({ ok: true });
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });

  it("ignores a take-back on a check, and raises no alarm for any other refusal", async () => {
    const { ago, now, live, offline } = await scene();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const naming = { retractsClientEventId: crypto.randomUUID() };
    expect(await offline(naming)).toMatchObject({ ok: true });
    expect(await live({ ...naming, status: "cleared", occurredAt: now })).toMatchObject({
      ok: true,
    });
    expect(await offline({ status: "cleared", ...naming, occurredAt: ago(1) })).toEqual({
      ok: false,
      reason: "newer_event_exists",
    });
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });

  it("says a reused id is a conflict when it now names another line", async () => {
    const { line, offline } = await scene();
    const clientEventId = crypto.randomUUID();
    const stored = await offline({ clientEventId });
    expect(await offline({ clientEventId })).toMatchObject({ ...stored, duplicate: true });
    const other = await line("Radio");
    expect(await offline({ clientEventId, checklistItemId: other })).toEqual({
      ok: false,
      reason: "client_event_conflict",
    });
  });

  it("keeps a note only from a saved copy it can vouch for, and says when it dropped one", async () => {
    const { db, live, offline } = await scene();
    const dropped = { noteDisposition: "discarded_unverified_snapshot" };
    const clientEventId = crypto.randomUUID();
    expect(await offline({ note: "Seal cracked", clientEventId })).toMatchObject({
      ok: true,
      ...dropped,
    });
    expect(await offline({ note: "Seal cracked", tripId: crypto.randomUUID() })).toEqual({
      ok: false,
      reason: "trip_unavailable",
      ...dropped,
    });
    expect(await offline({ note: "   " })).not.toHaveProperty("noteDisposition");
    expect(await live({ note: "Seal cracked" })).not.toHaveProperty("noteDisposition");
    const rows = await db
      .select({
        note: preDepartureCheckEvents.note,
        source: preDepartureCheckEvents.source,
        id: preDepartureCheckEvents.clientEventId,
      })
      .from(preDepartureCheckEvents)
      .orderBy(preDepartureCheckEvents.seq);
    expect(rows.slice(-3)).toEqual([
      { note: null, source: "offline", id: clientEventId },
      { note: null, source: "offline", id: expect.any(String) },
      { note: "Seal cracked", source: "live", id: null },
    ]);
  });
});

it("tells an open manifest about a new check, never about a resend or a refusal", async () => {
  const { db, shop, trip, offline } = await scene();
  const manifest = await manifestOpenOn(db, shop.id, trip.id);
  const clientEventId = crypto.randomUUID();
  await offline({ clientEventId });
  const heard = await manifest.refreshes();
  expect(heard).toBeGreaterThan(0);
  expect(await offline({ clientEventId })).toMatchObject({ duplicate: true });
  expect(await offline({ checklistItemId: crypto.randomUUID() })).toMatchObject({ ok: false });
  expect(await manifest.refreshes()).toBe(heard);
});
