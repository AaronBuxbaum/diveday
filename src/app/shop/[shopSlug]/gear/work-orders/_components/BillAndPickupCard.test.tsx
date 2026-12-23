// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkOrder } from "@/db/schema";
import { staffTranslator } from "@/i18n/staff-messages";
import { EMPTY_DB } from "@/test/sentinel-db";
import { BillAndPickupCard } from "./BillAndPickupCard";

vi.mock("@/features/gear/work-order-follow-up/store", () => ({
  billAndPickupFacts: vi.fn(async () => ({
    readyNotice: null,
    bill: null,
    connected: false,
    canBill: true,
    customerHasEmail: true,
  })),
}));
vi.mock("../follow-up-actions", () => ({
  recordBenchPaymentAction: vi.fn(),
  resendReadyNoticeAction: vi.fn(),
  sendWorkOrderBillAction: vi.fn(),
}));
afterEach(cleanup);
const t = staffTranslator("en-US");
const AT = new Date("2026-06-01T12:00:00Z");
const pickedUp: WorkOrder = {
  id: "wo-1",
  shopId: "shop-1",
  personId: "person-1",
  gearItemId: null,
  number: 1,
  status: "picked_up",
  reportedProblem: "Free flow at depth",
  promisedOn: null,
  technicianPersonId: null,
  technicianNotes: null,
  workPerformed: null,
  receivedAt: AT,
  readyAt: AT,
  pickedUpAt: AT,
  outcome: null,
  outcomeNote: null,
  outcomeRecordedAt: null,
  outcomeRecordedByPersonId: null,
  unitPriorStatus: null,
  unitPriorServiceNote: null,
  deletedAt: null,
  deletedByPersonId: null,
  createdAt: AT,
  updatedAt: AT,
};
const props = {
  db: EMPTY_DB,
  shop: { id: "shop-1", slug: "blue-mantis", timezone: "America/New_York", currency: "USD" },
  workOrder: pickedUp,
  lineCount: 2,
  totalCents: 5400,
  viewerPersonId: "staff-1",
  locale: "en-US",
  t,
};

describe("a concurrent pickup while the ready-message form was open", () => {
  it("still renders the stale-send refusal without a ready-message history record", async () => {
    render(await BillAndPickupCard({ ...props, notice: "ready-not-ready" }));
    expect(screen.getByText(t("benchFollowUp.notice.readyNotReady"))).toBeVisible();
    expect(screen.queryByText(t("benchFollowUp.ready.pending"))).toBeNull();
    expect(screen.queryByRole("button", { name: t("benchFollowUp.ready.send") })).toBeNull();
  });
});
