// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirectedTo } from "@/test/staff-session";

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  returnGearReservation: vi.fn(),
  checkOutGearReservation: vi.fn(),
  releaseGearReservation: vi.fn(),
  createGearItem: vi.fn(),
  restoreGearItem: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({ db: "pool" })) }));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock("@/db/gear/gear", () => mocks);

const {
  checkOutGearReservationAction,
  createGearItemAction,
  releaseGearReservationAction,
  restoreGearItemAction,
} = await import("./actions");

const RESERVATION = "0e6b6f0c-2f4f-4f4e-9d5c-1b1f3f1b1a01";
const UNIT = "0e6b6f0c-2f4f-4f4e-9d5c-1b1f3f1b1a02";

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({
    user: { shopId: "shop-1", shopSlug: "reef", personId: "person-1", roles: ["captain"] },
  });
});

describe("a reservation verb", () => {
  it("lands on the register when posted from the register", async () => {
    mocks.checkOutGearReservation.mockResolvedValue({ ok: true });
    expect(
      await redirectedTo(() => checkOutGearReservationAction(form({ reservationId: RESERVATION }))),
    ).toBe("/shop/reef/gear?notice=checked-out");
  });

  it("lands back on the unit when the form names it, refusal included", async () => {
    mocks.checkOutGearReservation.mockResolvedValue({ ok: false, reason: "already_returned" });
    expect(
      await redirectedTo(() =>
        checkOutGearReservationAction(form({ reservationId: RESERVATION, gearItemId: UNIT })),
      ),
    ).toBe(`/shop/reef/gear/${UNIT}?notice=already-returned`);
  });

  it("records who released the hold", async () => {
    mocks.releaseGearReservation.mockResolvedValue({ ok: true });
    await redirectedTo(() => releaseGearReservationAction(form({ reservationId: RESERVATION })));
    expect(mocks.releaseGearReservation).toHaveBeenCalledWith(
      { db: "pool" },
      { shopId: "shop-1", reservationId: RESERVATION, releasedByPersonId: "person-1" },
    );
  });

  it("refuses a form with no real reservation before touching the database", async () => {
    expect(
      await redirectedTo(() => releaseGearReservationAction(form({ reservationId: "nope" }))),
    ).toBe("/shop/reef/gear?notice=invalid");
    expect(mocks.releaseGearReservation).not.toHaveBeenCalled();
  });
});

describe("adding and restoring a unit", () => {
  const unit = {
    kind: "bcd",
    label: "B-1",
    size: "M",
    serialNumber: "",
    brandModel: "",
    purchasedOn: "",
  };

  it("names the date box when the date is what refused", async () => {
    expect(
      await redirectedTo(() => createGearItemAction(form({ ...unit, purchasedOn: "2026-12-041" }))),
    ).toBe("/shop/reef/gear?notice=invalid-date");
    expect(mocks.createGearItem).not.toHaveBeenCalled();
  });

  it("lands the database's refusal in its kebab spelling", async () => {
    mocks.createGearItem.mockResolvedValue({ ok: false, reason: "duplicate_label" });
    expect(await redirectedTo(() => createGearItemAction(form(unit)))).toBe(
      "/shop/reef/gear?notice=duplicate-label",
    );
  });

  it("words a tag collision on restore apart from the add form's", async () => {
    mocks.restoreGearItem.mockResolvedValue({ ok: false, reason: "duplicate_label" });
    expect(await redirectedTo(() => restoreGearItemAction(form({ gearItemId: UNIT })))).toBe(
      "/shop/reef/gear?notice=restore-duplicate-label",
    );
  });
});
