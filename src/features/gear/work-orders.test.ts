import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { createGearItem } from "@/db/gear/gear";
import {
  customerGearItems,
  gearItems,
  peopleWithRemoved,
  personRoles,
  shops,
  userAccounts,
  workOrders,
} from "@/db/schema/index";
import { createDiver } from "@/features/people/divers/store";
import { anonymizeDiver } from "@/features/records/anonymize";
import type { Role } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { getWorkOrderDetail } from "./work-order-reads";
import {
  addCustomerGearItem,
  createWorkOrder,
  deleteCustomerGearItem,
  deleteWorkOrder,
  listCustomerGearItems,
  recordWorkOrder,
  setWorkOrderStatus,
} from "./work-orders";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

const TODAY = "2026-10-08";

/**
 * A shop of this suite's own, for the reason `gear-test-fixtures.ts` keeps one: the
 * seeded demo now ships work orders of its own, and asserting counts against
 * it would pin the demo's bench. A fresh shop keeps every assertion about the
 * rows the test wrote, and doubles as proof the readers are shop-scoped.
 */
async function workOrderShopContext() {
  const { db } = ctx;
  const [shop] = await db
    .insert(shops)
    .values({ name: "Work Order Divers", slug: "work-order-test", timezone: "America/New_York" })
    .returning();
  if (!shop) throw new Error("work order test shop insert failed");
  return { db, shop };
}

async function diver(db: AppDb, shopId: string, fullName: string) {
  const person = await createDiver(db, {
    shopId,
    fullName,
    email: `${fullName.toLowerCase().replace(/[^a-z]+/g, "-")}@example.com`,
  });
  if (!person) throw new Error("diver insert failed");
  return person;
}

/** A member of the shop's staff — the only kind of person a ticket may be handed to. */
async function staff(db: AppDb, shopId: string, fullName: string, role: Role = "instructor") {
  const [person] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!person) throw new Error("staff insert failed");
  await db.insert(personRoles).values({ personId: person.id, role });
  return person;
}

/** A diver the shop removed and erased, the way the record's own erase leaves them. */
async function erased(db: AppDb, shopId: string, personId: string) {
  // Erasure is owner-only and checks for a live account, as it does in the app.
  const owner = await staff(db, shopId, "Olu Owner", "owner");
  await db.insert(userAccounts).values({
    personId: owner.id,
    email: `owner.${owner.id}@example.com`,
    hashedPassword: "x",
    status: "active",
  });
  const outcome = await anonymizeDiver(db, { shopId, personId, actorPersonId: owner.id });
  if (!outcome.ok) throw new Error(`erase refused: ${outcome.reason}`);
}

async function rivalShop(db: AppDb, slug: string) {
  const [rival] = await db
    .insert(shops)
    .values({ name: "Rival Reef", slug, timezone: "America/New_York" })
    .returning();
  if (!rival) throw new Error("rival shop insert failed");
  return rival;
}

async function unitStatus(db: AppDb, gearItemId: string) {
  const [row] = await db
    .select({ status: gearItems.status, serviceNote: gearItems.serviceNote })
    .from(gearItems)
    .where(eq(gearItems.id, gearItemId));
  return row;
}

async function customerPiece(
  db: AppDb,
  shopId: string,
  personId: string,
  kind: "regulator" | "bcd" | "wetsuit" = "regulator",
) {
  const outcome = await addCustomerGearItem(db, {
    shopId,
    personId,
    kind,
    brandModel: "Apeks XTX200",
    serialNumber: "AP-9001",
  });
  if (!outcome.ok) throw new Error(`piece refused: ${outcome.reason}`);
  return outcome.item;
}

async function customerTicket(db: AppDb, shopId: string, personId: string, pieceId: string) {
  const outcome = await createWorkOrder(db, {
    shopId,
    personId,
    customerGearItemIds: [pieceId],
    reportedProblem: "Free-flows at depth",
  });
  if (!outcome.ok) throw new Error(`ticket refused: ${outcome.reason}`);
  return outcome.workOrder;
}

describe("a customer's own gear", () => {
  it("records a piece on the diver's record and reads it back", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    expect(piece.kind).toBe("regulator");
    expect(await listCustomerGearItems(db, shop.id, maya.id)).toHaveLength(1);
  });

  it("refuses a service-due date that is not a date", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const outcome = await addCustomerGearItem(db, {
      shopId: shop.id,
      personId: maya.id,
      kind: "regulator",
      serviceDueOn: "next spring",
    });
    expect(outcome).toEqual({ ok: false, reason: "invalid_date" });
  });

  it("gives a cylinder its two dates and never a service date", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const outcome = await addCustomerGearItem(db, {
      shopId: shop.id,
      personId: maya.id,
      kind: "tank",
      serviceDueOn: "2027-01-01",
      inspectionDueOn: "2027-03-01",
      hydroDueOn: "2030-03-01",
    });
    if (!outcome.ok) throw new Error("tank refused");
    expect(outcome.item.serviceDueOn).toBeNull();
    expect(outcome.item.inspectionDueOn).toBe("2027-03-01");
    expect(outcome.item.hydroDueOn).toBe("2030-03-01");
  });

  it("refuses a piece for a person of another shop, writing nothing", async () => {
    const { db, shop } = await workOrderShopContext();
    const rival = await rivalShop(db, "rival-work-orders-piece");
    const outsider = await diver(db, rival.id, "Out Sider");
    expect(
      await addCustomerGearItem(db, { shopId: shop.id, personId: outsider.id, kind: "regulator" }),
    ).toEqual({ ok: false, reason: "not_found" });
    const rows = await db
      .select()
      .from(customerGearItems)
      .where(eq(customerGearItems.personId, outsider.id));
    expect(rows).toHaveLength(0);
  });

  it("refuses to add to the gear of a diver the shop erased", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    await erased(db, shop.id, maya.id);
    expect(
      await addCustomerGearItem(db, { shopId: shop.id, personId: maya.id, kind: "bcd" }),
    ).toEqual({ ok: false, reason: "not_found" });
  });

  it("deletes a piece softly and keeps it off the live list", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);

    const deleted = await deleteCustomerGearItem(db, {
      shopId: shop.id,
      customerGearItemId: piece.id,
      deletedByPersonId: maya.id,
    });
    expect(deleted.ok).toBe(true);
    expect(await listCustomerGearItems(db, shop.id, maya.id)).toHaveLength(0);
    const [row] = await db
      .select()
      .from(customerGearItems)
      .where(eq(customerGearItems.id, piece.id));
    expect(row?.deletedAt).not.toBeNull();
  });

  it("refuses to delete a piece that is on an open ticket", async () => {
    // The shop physically has it; hiding the row would leave a technician
    // holding a regulator the record no longer admits to.
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    await customerTicket(db, shop.id, maya.id, piece.id);

    expect(
      await deleteCustomerGearItem(db, { shopId: shop.id, customerGearItemId: piece.id }),
    ).toEqual({ ok: false, reason: "on_open_work_order" });
  });

  it("lets the piece go once the ticket is collected", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);
    await setWorkOrderStatus(db, {
      shopId: shop.id,
      workOrderId: ticket.id,
      status: "picked_up",
    });
    expect(
      (await deleteCustomerGearItem(db, { shopId: shop.id, customerGearItemId: piece.id })).ok,
    ).toBe(true);
  });

  it("keeps another shop's pieces out of this shop's reads and writes", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const [rival] = await db
      .insert(shops)
      .values({ name: "Rival Reef", slug: "rival-work-orders", timezone: "America/New_York" })
      .returning();
    if (!rival) throw new Error("rival shop insert failed");

    expect(await listCustomerGearItems(db, rival.id, maya.id)).toEqual([]);
    expect(
      await deleteCustomerGearItem(db, { shopId: rival.id, customerGearItemId: piece.id }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("opening a ticket", () => {
  it("opens a customer ticket with its pieces and a created event", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const outcome = await createWorkOrder(db, {
      shopId: shop.id,
      personId: maya.id,
      customerGearItemIds: [piece.id],
      reportedProblem: "Free-flows at depth",
      promisedOn: "2026-10-15",
      actorPersonId: maya.id,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const detail = await getWorkOrderDetail(db, shop.id, outcome.workOrder.id, {
      todayLocal: TODAY,
    });
    expect(detail?.workOrder.status).toBe("received");
    expect(detail?.personName).toBe("Maya Pressure");
    expect(detail?.pieces.map((piece) => piece.id)).toEqual([piece.id]);
    expect(detail?.events.map((event) => event.kind)).toEqual(["created"]);
    expect(detail?.totalCents).toBe(0);
  });

  it("opens a bench ticket on one of the shop's own units", async () => {
    const { db, shop } = await workOrderShopContext();
    const unit = await createGearItem(db, { shopId: shop.id, kind: "regulator", label: "Reg #9" });
    if (!unit.ok) throw new Error("unit insert failed");
    const outcome = await createWorkOrder(db, {
      shopId: shop.id,
      gearItemId: unit.item.id,
      reportedProblem: "Second stage leaks",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const detail = await getWorkOrderDetail(db, shop.id, outcome.workOrder.id, {
      todayLocal: TODAY,
    });
    expect(detail?.gearItemLabel).toBe("Reg #9");
    expect(detail?.personName).toBeNull();
    // The unit is off the wall for as long as it is on the bench, with the
    // problem as the note a packer reads.
    expect(await unitStatus(db, unit.item.id)).toEqual({
      status: "needs_service",
      serviceNote: "Second stage leaks",
    });
  });

  it("numbers tickets per shop from 1, and never reuses a deleted one's number", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const first = await customerTicket(db, shop.id, maya.id, piece.id);
    const second = await customerTicket(db, shop.id, maya.id, piece.id);
    expect([first.number, second.number]).toEqual([1, 2]);
    await deleteWorkOrder(db, { shopId: shop.id, workOrderId: second.id });
    const third = await customerTicket(db, shop.id, maya.id, piece.id);
    expect(third.number).toBe(3);

    const rival = await rivalShop(db, "rival-work-orders-numbers");
    const sam = await diver(db, rival.id, "Sam Surface");
    const theirs = await customerPiece(db, rival.id, sam.id);
    expect((await customerTicket(db, rival.id, sam.id, theirs.id)).number).toBe(1);
  });

  it("refuses a customer from another shop, or one the shop erased", async () => {
    const { db, shop } = await workOrderShopContext();
    const rival = await rivalShop(db, "rival-work-orders-customer");
    const outsider = await diver(db, rival.id, "Out Sider");
    const theirPiece = await customerPiece(db, rival.id, outsider.id);
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: outsider.id,
        customerGearItemIds: [theirPiece.id],
        reportedProblem: "Leaks",
      }),
    ).toEqual({ ok: false, reason: "not_found" });

    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    await erased(db, shop.id, maya.id);
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        customerGearItemIds: [piece.id],
        reportedProblem: "Leaks",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });

  it("hands a new ticket only to a live member of this shop's staff", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const rival = await rivalShop(db, "rival-work-orders-new-tech");
    const outsider = await staff(db, rival.id, "Outside Tech");
    const open = (technicianPersonId: string) =>
      createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        customerGearItemIds: [piece.id],
        reportedProblem: "Leaks",
        technicianPersonId,
      });
    expect(await open(outsider.id)).toEqual({ ok: false, reason: "unknown_technician" });
    expect(await open(maya.id)).toEqual({ ok: false, reason: "unknown_technician" });
    const tech = await staff(db, shop.id, "Theo Bench");
    expect((await open(tech.id)).ok).toBe(true);
  });

  it("refuses a ticket with no subject, two subjects, or no pieces", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const unit = await createGearItem(db, { shopId: shop.id, kind: "bcd", label: "BCD #9" });
    if (!unit.ok) throw new Error("unit insert failed");

    expect(await createWorkOrder(db, { shopId: shop.id, reportedProblem: "Something" })).toEqual({
      ok: false,
      reason: "no_subject",
    });
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        gearItemId: unit.item.id,
        reportedProblem: "Something",
      }),
    ).toEqual({ ok: false, reason: "two_subjects" });
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        customerGearItemIds: [],
        reportedProblem: "Something",
      }),
    ).toEqual({ ok: false, reason: "no_items" });
  });

  it("refuses an empty problem and an unreadable promised date", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        customerGearItemIds: [piece.id],
        reportedProblem: "   ",
      }),
    ).toEqual({ ok: false, reason: "empty_problem" });
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        customerGearItemIds: [piece.id],
        reportedProblem: "Free-flows",
        promisedOn: "soon",
      }),
    ).toEqual({ ok: false, reason: "invalid_date" });
  });

  it("refuses a piece that belongs to somebody else", async () => {
    // A stale tab must not be able to put another diver's regulator on this
    // ticket, which is also how the diver's name would reach the wrong record.
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const sam = await diver(db, shop.id, "Sam Surface");
    const theirs = await customerPiece(db, shop.id, sam.id);
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        personId: maya.id,
        customerGearItemIds: [theirs.id],
        reportedProblem: "Free-flows",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    // Nothing was written by the refused attempt.
    const rows = await db.select().from(workOrders).where(eq(workOrders.shopId, shop.id));
    expect(rows).toHaveLength(0);
  });

  it("refuses a unit from another shop", async () => {
    const { db, shop } = await workOrderShopContext();
    const [rival] = await db
      .insert(shops)
      .values({ name: "Rival Reef", slug: "rival-work-orders-2", timezone: "America/New_York" })
      .returning();
    if (!rival) throw new Error("rival shop insert failed");
    const unit = await createGearItem(db, { shopId: rival.id, kind: "bcd", label: "BCD #r" });
    if (!unit.ok) throw new Error("unit insert failed");
    expect(
      await createWorkOrder(db, {
        shopId: shop.id,
        gearItemId: unit.item.id,
        reportedProblem: "Leaks",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("moving a ticket", () => {
  it("records every move in history and stamps ready and picked up", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);

    for (const status of ["in_progress", "waiting_on_parts", "ready", "picked_up"] as const) {
      expect(
        (
          await setWorkOrderStatus(db, {
            shopId: shop.id,
            workOrderId: ticket.id,
            status,
          })
        ).ok,
      ).toBe(true);
    }

    const detail = await getWorkOrderDetail(db, shop.id, ticket.id, { todayLocal: TODAY });
    expect(detail?.workOrder.status).toBe("picked_up");
    expect(detail?.workOrder.readyAt).not.toBeNull();
    expect(detail?.workOrder.pickedUpAt).not.toBeNull();
    expect(detail?.events.map((event) => event.toStatus)).toEqual([
      "received",
      "in_progress",
      "waiting_on_parts",
      "ready",
      "picked_up",
    ]);
  });

  it("keeps the first ready stamp when a ticket goes back on the bench", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);
    const first = await setWorkOrderStatus(db, {
      shopId: shop.id,
      workOrderId: ticket.id,
      status: "ready",
    });
    if (!first.ok) throw new Error("move refused");
    await setWorkOrderStatus(db, {
      shopId: shop.id,
      workOrderId: ticket.id,
      status: "in_progress",
    });
    const again = await setWorkOrderStatus(db, {
      shopId: shop.id,
      workOrderId: ticket.id,
      status: "ready",
    });
    expect(again.ok && again.workOrder.readyAt?.getTime()).toBe(first.workOrder.readyAt?.getTime());
  });

  it("refuses a move to the status it is already on, and any move off picked up", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);
    expect(
      await setWorkOrderStatus(db, {
        shopId: shop.id,
        workOrderId: ticket.id,
        status: "received",
      }),
    ).toEqual({ ok: false, reason: "already" });
    await setWorkOrderStatus(db, {
      shopId: shop.id,
      workOrderId: ticket.id,
      status: "picked_up",
    });
    expect(
      await setWorkOrderStatus(db, {
        shopId: shop.id,
        workOrderId: ticket.id,
        status: "in_progress",
      }),
    ).toEqual({ ok: false, reason: "closed" });
  });

  it("saves what came in, the bench notes and the technician in one write", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const tech = await staff(db, shop.id, "Theo Bench");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);

    const saved = await recordWorkOrder(db, {
      shopId: shop.id,
      workOrderId: ticket.id,
      reportedProblem: "Free-flows below 20 m",
      promisedOn: "2026-10-20",
      technicianPersonId: tech.id,
      technicianNotes: "Seat worn, diaphragm fine",
      workPerformed: "Replaced the second-stage seat and retuned",
    });
    expect(saved.ok).toBe(true);
    const detail = await getWorkOrderDetail(db, shop.id, ticket.id, { todayLocal: TODAY });
    expect(detail?.workOrder.reportedProblem).toBe("Free-flows below 20 m");
    expect(detail?.workOrder.promisedOn).toBe("2026-10-20");
    expect(detail?.technicianName).toBe("Theo Bench");
    // Bench notes and what the customer is told stay two fields.
    expect(detail?.workOrder.technicianNotes).toBe("Seat worn, diaphragm fine");
    expect(detail?.workOrder.workPerformed).toBe("Replaced the second-stage seat and retuned");
  });

  it("records a hand-over only when the technician actually changes", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const tech = await staff(db, shop.id, "Theo Bench");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);
    const base = { shopId: shop.id, workOrderId: ticket.id, reportedProblem: "Leaks" };
    const handOvers = async () =>
      (await getWorkOrderDetail(db, shop.id, ticket.id, { todayLocal: TODAY }))?.events.filter(
        (event) => event.kind === "technician_assigned",
      ) ?? [];

    // Saving the notes with nobody on the ticket hands it to nobody.
    await recordWorkOrder(db, { ...base, technicianPersonId: null });
    expect(await handOvers()).toHaveLength(0);

    await recordWorkOrder(db, { ...base, technicianPersonId: tech.id });
    // A second save that leaves the technician alone is a notes edit, not a hand-over.
    await recordWorkOrder(db, {
      ...base,
      technicianPersonId: tech.id,
      technicianNotes: "Ordered kit",
    });
    expect(await handOvers()).toHaveLength(1);

    await recordWorkOrder(db, { ...base, technicianPersonId: null });
    const events = await handOvers();
    expect(events).toHaveLength(2);
    expect(events.at(-1)?.technicianPersonId).toBeNull();
  });

  it("refuses an empty problem, a bad date and another shop's person, writing nothing", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);
    const rival = await rivalShop(db, "rival-work-orders-tech");
    const outsider = await staff(db, rival.id, "Outside Tech");
    // A diver of this very shop is not staff, so not somebody to hand gear to.
    const sam = await diver(db, shop.id, "Sam Surface");
    const base = { shopId: shop.id, workOrderId: ticket.id, technicianPersonId: null };

    expect(
      await recordWorkOrder(db, { ...base, reportedProblem: "   ", technicianNotes: "lost" }),
    ).toEqual({ ok: false, reason: "empty_problem" });
    expect(
      await recordWorkOrder(db, { ...base, reportedProblem: "Leaks", promisedOn: "2026-13-40" }),
    ).toEqual({ ok: false, reason: "invalid_date" });
    expect(
      await recordWorkOrder(db, {
        ...base,
        reportedProblem: "Leaks",
        technicianPersonId: outsider.id,
        technicianNotes: "lost",
      }),
    ).toEqual({ ok: false, reason: "unknown_technician" });
    expect(
      await recordWorkOrder(db, { ...base, reportedProblem: "Leaks", technicianPersonId: sam.id }),
    ).toEqual({ ok: false, reason: "unknown_technician" });

    const detail = await getWorkOrderDetail(db, shop.id, ticket.id, { todayLocal: TODAY });
    expect(detail?.workOrder.technicianNotes).toBeNull();
    expect(detail?.workOrder.technicianPersonId).toBeNull();
  });

  it("refuses every write from another shop", async () => {
    const { db, shop } = await workOrderShopContext();
    const maya = await diver(db, shop.id, "Maya Pressure");
    const piece = await customerPiece(db, shop.id, maya.id);
    const ticket = await customerTicket(db, shop.id, maya.id, piece.id);
    const [rival] = await db
      .insert(shops)
      .values({ name: "Rival Reef", slug: "rival-work-orders-3", timezone: "America/New_York" })
      .returning();
    if (!rival) throw new Error("rival shop insert failed");

    expect(
      await setWorkOrderStatus(db, {
        shopId: rival.id,
        workOrderId: ticket.id,
        status: "ready",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      await recordWorkOrder(db, {
        shopId: rival.id,
        workOrderId: ticket.id,
        reportedProblem: "nothing",
        technicianPersonId: null,
        workPerformed: "nothing",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await getWorkOrderDetail(db, rival.id, ticket.id, { todayLocal: TODAY })).toBeNull();
  });
});
