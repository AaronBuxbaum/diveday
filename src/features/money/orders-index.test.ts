import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { getOrdersIndex } from "./orders-index";

const ctx = fileScopedShopContext();

const firstPage = {
  filter: {},
  page: 1,
  imported: null,
  personFilter: undefined,
  tripFilter: undefined,
};

describe("getOrdersIndex — what the Orders index lets a person do", () => {
  it("lets the owner reconcile, manage and export orders", async () => {
    const { db, shop } = ctx;
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const index = await getOrdersIndex(db, shop, owner, firstPage);
    expect(index.can).toEqual({ reconcilePayments: true, manageOrders: true, exportOrders: true });
  });

  it("lets a signed-in captain do none of it", async () => {
    const { db, shop } = ctx;
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    const index = await getOrdersIndex(db, shop, captain, firstPage);
    expect(index.can).toEqual({
      reconcilePayments: false,
      manageOrders: false,
      exportOrders: false,
    });
  });
});
