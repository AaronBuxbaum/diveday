import { describe, expect, it } from "vitest";
import * as authz from "./authz";
import { ALL_ROLES, type Role } from "./authz";

const MATRIX: Record<string, readonly Role[]> = {
  addDiver: [
    "owner",
    "manager",
    "instructor",
    "assistant_instructor",
    "divemaster",
    "captain",
    "crew",
  ],
  backfillIntegrations: ["owner"],
  callDayBlowout: ["owner", "manager", "captain"],
  configureTrips: ["owner", "manager", "instructor"],
  deleteDiver: ["owner", "manager"],
  editCourseTemplates: ["owner", "manager"],
  editDiveSites: ["owner", "manager"],
  erasePersonalData: ["owner"],
  exportDisputeSheet: ["owner", "manager"],
  exportIncidentRecord: ["owner"],
  exportShopData: ["owner", "manager"],
  importShopData: ["owner", "manager"],
  manageBilling: ["owner"],
  manageBoats: ["owner", "manager"],
  manageMessagingSettings: ["owner", "manager"],
  manageOrders: ["owner", "manager"],
  managePaymentSettings: ["owner", "manager"],
  manageSafetyChecklist: ["owner", "manager"],
  manageShopSettings: ["owner", "manager"],
  manageStaffAccounts: ["owner", "manager"],
  manageTripTags: ["owner", "manager"],
  manageWaiverTemplates: ["owner", "manager"],
  mergeDiver: ["owner", "manager"],
  overrideCertBlock: ["owner", "manager", "instructor"],
  overrideGearRequest: ["owner", "manager", "instructor", "divemaster"],
  printMedicalAlerts: [
    "owner",
    "manager",
    "instructor",
    "assistant_instructor",
    "divemaster",
    "captain",
    "crew",
  ],
  quoteCharter: ["owner", "manager"],
  readCrewAwayNote: ["owner", "manager"],
  readDiverMedicalForm: [
    "owner",
    "manager",
    "instructor",
    "assistant_instructor",
    "divemaster",
    "captain",
    "crew",
  ],
  readEveryIncidentReport: ["owner", "manager"],
  readMedicalAnswers: ["owner", "manager"],
  readMedicalClearanceDocument: ["owner", "manager"],
  readPrivateRecapPulse: ["owner", "manager"],
  readShopAnswers: [
    "owner",
    "manager",
    "instructor",
    "assistant_instructor",
    "divemaster",
    "captain",
    "crew",
  ],
  refund: ["owner", "manager"],
  replyToReviews: ["owner", "manager"],
  retireMedicalRefusal: ["owner", "manager"],
  viewShopActivity: ["owner", "manager"],
  viewShopReports: ["owner", "manager"],
};

const NOBODY_PASSES_WITHOUT_ROLES: readonly string[] = [];

type RoleGate = (roles: readonly Role[] | undefined) => boolean;

const roleGates = new Map(
  Object.entries(authz)
    .filter(
      ([name, value]) =>
        /^can[A-Z]/.test(name) && typeof value === "function" && value.length === 1,
    )
    .map(([name, value]) => [`${name[3]?.toLowerCase()}${name.slice(4)}`, value as RoleGate]),
);

function answer(capability: string, roles: readonly Role[] | undefined): boolean {
  const gate = roleGates.get(capability);
  if (!gate) throw new Error(`no gate for ${capability}`);
  return gate(roles);
}

describe("who may do what", () => {
  it("has a row for every capability and a capability for every row", () => {
    expect([...roleGates.keys()].sort()).toEqual(Object.keys(MATRIX).sort());
  });

  it.each(Object.entries(MATRIX))("%s passes exactly its roles", (capability, roles) => {
    expect(ALL_ROLES.filter((role) => answer(capability, [role]))).toEqual(roles);
  });

  it("passes nobody without roles", () => {
    const passes = Object.keys(MATRIX).filter(
      (capability) => answer(capability, undefined) || answer(capability, []),
    );
    expect(passes).toEqual(NOBODY_PASSES_WITHOUT_ROLES);
  });

  it.each(Object.keys(MATRIX))("%s answers several roles as any one of them", (capability) => {
    for (const first of ALL_ROLES) {
      for (const second of ALL_ROLES) {
        expect(answer(capability, [first, second])).toBe(
          answer(capability, [first]) || answer(capability, [second]),
        );
      }
    }
  });
});
