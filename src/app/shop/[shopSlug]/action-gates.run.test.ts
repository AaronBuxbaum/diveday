import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { recordRentalFit } from "@/db/gear/rental-fit";
import { personRoles, trips } from "@/db/schema";
import { callDayBlowout, listDayBlowoutDepartures } from "@/db/trips/blowouts";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { ALL_ROLES, can, type Permission, type Role } from "@/lib/accounts/authz";
import { rentalFitSizeText } from "@/lib/gear/rental-fit-text";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAsPerson } from "@/test/harness";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";
import { hideFirstRunAction } from "./_components/today/first-run-actions";
import { saveProfileAction, setNeedsStaffFitAction } from "./divers/[personId]/fit-actions";
import { eraseGuardianEmailAction, mergeDiverAction } from "./divers/[personId]/record-actions";
import { createCounterRentalAction } from "./gear/rentals/actions";
import { sendWorkOrderBillAction } from "./gear/work-orders/follow-up-actions";
import { callDayBlowoutAction } from "./schedule/blowout/day/[date]/actions";
import { loadBuilderOptionsAction, loadMovePreflightAction } from "./schedule/board/loader-actions";
import { retryMediaDeletionAction } from "./settings/data-actions";
import { dockBoardAction } from "./settings/dock-board/actions";
import { testBackupAction } from "./settings/export/actions";
import { importContactsAction, previewContactImportAction } from "./settings/import/actions";
import { suggestAddressAction } from "./settings/shop-actions";
import { testWhatsAppAction } from "./settings/whatsapp/actions";

const { markShopSetupHidden, retryMediaDeletion } = vi.hoisted(() => ({
  markShopSetupHidden: vi.fn(async () => undefined),
  retryMediaDeletion: vi.fn(async () => true),
}));

vi.mock("@/db/trips/blowouts", async (original) => ({
  ...(await original<typeof import("@/db/trips/blowouts")>()),
  callDayBlowout: vi.fn(async () => []),
  listDayBlowoutDepartures: vi.fn(async () => []),
}));
vi.mock("@/features/shop-setup/setup-facts", async (original) => ({
  ...(await original<typeof import("@/features/shop-setup/setup-facts")>()),
  markShopSetupHidden,
}));
vi.mock("@/db/platform/media-deletions", async (original) => ({
  ...(await original<typeof import("@/db/platform/media-deletions")>()),
  retryMediaDeletion,
}));

vi.mock("@/features/accounts/step-up", () => ({ hasRequiredStepUp: vi.fn(async () => false) }));

const ctx = fileScopedShopContext();
const ID = "00000000-0000-4000-8000-000000000001";
const STAFF = ALL_ROLES.filter((role) => role !== "diver");

async function signInHolding(role: Role) {
  const personId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
  await ctx.db.update(personRoles).set({ role }).where(eq(personRoles.personId, personId));
  await signInAsPerson(personId);
  return personId;
}

function form(fields: Record<string, string>) {
  const posted = new FormData();
  for (const [name, value] of Object.entries(fields)) posted.set(name, value);
  return posted;
}

function eachRole(permission: Permission, answers: (admitted: boolean) => Promise<void>) {
  it.each(STAFF)("answers a %s as the permission says", async (role) => {
    await signInHolding(role);
    await answers(can([role], permission));
  });
}

const landsWith = async (run: () => Promise<unknown>) =>
  new URL(await redirectedTo(run), "https://shop.invalid").searchParams.get("notice");

describe("an invoice for a counter rental", () => {
  eachRole("manageOrders", async (admitted) => {
    const posted = form({
      personId: ID,
      from: "2027-01-02",
      until: "2027-01-03",
      payment: "invoice",
    });
    const refused = (await landsWith(() => createCounterRentalAction(posted))) === "not-authorized";
    expect(refused).toBe(!admitted);
  });
});

describe("a work order's bill", () => {
  eachRole("manageOrders", async (admitted) => {
    const to = await redirectedTo(() => sendWorkOrderBillAction(form({ workOrderId: ID })));
    expect(to).toBe(
      `/shop/${ctx.shop.slug}/gear/work-orders/${ID}?notice=${admitted ? "not-found" : "bill-not-authorized"}`,
    );
  });
});

describe("a day's weather call", () => {
  eachRole("callDayBlowout", async (admitted) => {
    vi.mocked(callDayBlowout).mockClear();
    vi.mocked(listDayBlowoutDepartures).mockResolvedValueOnce([
      {
        id: ID,
        title: "Two-tank reef",
        startsAt: new Date("2099-01-02T15:00:00Z"),
        endsAt: new Date("2099-01-02T19:00:00Z"),
        status: "scheduled",
        booked: 0,
        calledOff: false,
        rollCallStarted: false,
        unsent: 0,
        crew: [],
      },
    ]);
    const to = await redirectedTo(() => callDayBlowoutAction("2099-01-02", form({ tripId: ID })));
    vi.mocked(listDayBlowoutDepartures).mockReset();
    if (!admitted) {
      expect(to).toBe(`/shop/${ctx.shop.slug}?notice=day-blowout-not-authorized`);
      expect(callDayBlowout).not.toHaveBeenCalled();
      return;
    }
    const [role] = await ctx.db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(
        eq(
          personRoles.personId,
          await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL),
        ),
      );
    expect(callDayBlowout).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ refunds: role?.role === "captain" ? "queue" : "release" }),
    );
  });
});

describe("a diver's record", () => {
  const owner = () => seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);

  eachRole("mergeDiver", async (admitted) => {
    const diver = await owner();
    expect(await landsWith(() => mergeDiverAction(diver, form({ survivorId: "nobody" })))).toBe(
      admitted ? "merge-invalid" : "not-authorized-merge",
    );
  });

  eachRole("erasePersonalData", async (admitted) => {
    const diver = await owner();
    const mistyped = form({ email: "guardian@example.com", confirmEmail: "other@example.com" });
    expect(await landsWith(() => eraseGuardianEmailAction(diver, mistyped))).toBe(
      admitted ? "guardian-email-mismatch" : "not-authorized-guardian-email",
    );
  });
});

describe("a diver's rental fit", () => {
  const owner = () => seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  const refusal = (diver: string) =>
    `/shop/${ctx.shop.slug}/divers/${diver}?notice=not-authorized-fit&form=fit#gear`;

  eachRole("overrideGearRequest", async (admitted) => {
    const diver = await owner();
    await recordRentalFit(ctx.db, {
      shopId: ctx.shop.id,
      personId: diver,
      bcdSize: rentalFitSizeText.parse("M"),
    });
    const to = await redirectedTo(() => saveProfileAction(diver, form({ bcdSize: "L" })));
    expect(to === refusal(diver)).toBe(!admitted);
  });

  it("lets anyone on staff record the first one", async () => {
    await signInHolding("crew");
    const diver = await owner();
    expect(await landsWith(() => saveProfileAction(diver, form({ bcdSize: "L" })))).toBe(
      "profile-saved",
    );
  });

  eachRole("overrideGearRequest", async (admitted) => {
    const diver = await owner();
    await recordRentalFit(ctx.db, {
      shopId: ctx.shop.id,
      personId: diver,
      bcdSize: rentalFitSizeText.parse("M"),
    });
    expect(await landsWith(() => setNeedsStaffFitAction(diver, form({ needed: "on" })))).toBe(
      "fit-flagged",
    );
    const to = await redirectedTo(() => setNeedsStaffFitAction(diver, form({})));
    expect(to === refusal(diver)).toBe(!admitted);
  });
});

describe("the schedule builder's reads", () => {
  eachRole("configureTrips", async (admitted) => {
    const { diveSites } = await loadBuilderOptionsAction();
    expect(diveSites.length > 0).toBe(admitted);
    const [trip] = await ctx.db
      .select({ id: trips.id })
      .from(trips)
      .where(eq(trips.shopId, ctx.shop.id))
      .limit(1);
    expect((await loadMovePreflightAction(trip?.id ?? ID)) !== null).toBe(admitted);
  });
});

describe("settings a page never draws for a refused role", () => {
  eachRole("manageShopSettings", async (admitted) => {
    markShopSetupHidden.mockClear();
    retryMediaDeletion.mockClear();
    await hideFirstRunAction();
    await retryMediaDeletionAction(form({ attemptId: ID }));
    expect(markShopSetupHidden).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect(retryMediaDeletion).toHaveBeenCalledTimes(admitted ? 1 : 0);
    expect((await dockBoardAction(null, form({ intent: "off" }))).status).toBe(
      admitted ? "off" : "denied",
    );
    expect(await suggestAddressAction("x")).toEqual(
      admitted ? { status: "too_short" } : { status: "failed", reason: "not_permitted" },
    );
  });

  eachRole("importShopData", async (admitted) => {
    expect(await importContactsAction(null, form({ csv: "" }))).toEqual({
      status: "error",
      code: admitted ? "csv_required" : "not_owner_or_manager",
    });
    const preview = await previewContactImportAction(
      form({ csv: "Name,Email\nA Diver,a@b.invalid" }),
    );
    expect(preview.status).toBe(admitted ? "ready" : "error");
  });

  eachRole("manageMessagingSettings", async (admitted) => {
    expect(await landsWith(() => testWhatsAppAction(form({})))).toBe(
      admitted ? "invalid" : "not-authorized",
    );
  });

  eachRole("exportShopData", async (admitted) => {
    vi.mocked(hasRequiredStepUp).mockClear();
    const to = await redirectedTo(() => testBackupAction());
    expect(to === `/shop/${ctx.shop.slug}?notice=backup-not-authorized`).toBe(!admitted);
    expect(hasRequiredStepUp).toHaveBeenCalledTimes(admitted ? 1 : 0);
  });
});
