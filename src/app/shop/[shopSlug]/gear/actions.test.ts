// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { setGearItemStatusAction } from "./[id]/actions";
import {
  checkOutGearReservationAction,
  createGearItemAction,
  releaseGearReservationAction,
  restoreGearItemAction,
} from "./actions";

const mocks = vi.hoisted(() => ({
  returnGearReservation: vi.fn(),
  checkOutGearReservation: vi.fn(),
  releaseGearReservation: vi.fn(),
  createGearItem: vi.fn(),
  restoreGearItem: vi.fn(),
  setGearItemStatus: vi.fn(),
}));

vi.mock("@/db/gear/gear", () => mocks);

const RESERVATION = "0e6b6f0c-2f4f-4f4e-9d5c-1b1f3f1b1a01";
const UNIT = "0e6b6f0c-2f4f-4f4e-9d5c-1b1f3f1b1a02";

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  vi.clearAllMocks();
  signInAtFakeGate("captain", { personId: "person-1", shop: { id: "shop-1", slug: "reef" } });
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
    expect(mocks.releaseGearReservation).toHaveBeenCalledWith(SENTINEL_DB, {
      shopId: "shop-1",
      reservationId: RESERVATION,
      releasedByPersonId: "person-1",
    });
  });

  it("refuses a form with no real reservation before touching the database", async () => {
    expect(
      await redirectedTo(() => releaseGearReservationAction(form({ reservationId: "nope" }))),
    ).toBe("/shop/reef/gear?notice=invalid");
    expect(mocks.releaseGearReservation).not.toHaveBeenCalled();
  });
});

describe("moving a unit on or off the bench", () => {
  const seenAt = "2026-07-21T13:30:00.000Z";
  const reinstate = { gearItemId: UNIT, status: "in_service" };

  it("sends when the page was read, and says so when the unit changed since", async () => {
    mocks.setGearItemStatus.mockResolvedValue({ ok: false, reason: "changed" });
    expect(await redirectedTo(() => setGearItemStatusAction(form({ ...reinstate, seenAt })))).toBe(
      `/shop/reef/gear/${UNIT}?notice=changed`,
    );
    expect(mocks.setGearItemStatus).toHaveBeenCalledWith(
      SENTINEL_DB,
      expect.objectContaining({ ...reinstate, seenAt: new Date(seenAt) }),
    );
  });

  it("moves nothing for a form that does not say when it was read", async () => {
    expect(await redirectedTo(() => setGearItemStatusAction(form(reinstate)))).toBe(
      `/shop/reef/gear/${UNIT}?notice=invalid`,
    );
    expect(mocks.setGearItemStatus).not.toHaveBeenCalled();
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
