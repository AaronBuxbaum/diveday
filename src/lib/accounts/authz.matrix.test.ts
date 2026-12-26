import { describe, expect, it } from "vitest";
import {
  ALL_ROLES,
  AUDIENCES,
  type Audience,
  can,
  isAmong,
  PERMISSIONS,
  type Permission,
  type Role,
} from "./authz";

const MATRIX: Record<string, readonly Role[]> = {
  addDiver: [
    "owner",
    "manager",
    "instructor",
    "assistant_instructor",
    "divemaster",
    "captain",
    "crew",
    "desk",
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
  manageOrders: ["owner", "manager", "desk"],
  managePaymentSettings: ["owner", "manager"],
  manageSafetyChecklist: ["owner", "manager"],
  manageShopSettings: ["owner", "manager"],
  manageStaffAccounts: ["owner", "manager"],
  manageTripTags: ["owner", "manager"],
  manageWaiverTemplates: ["owner", "manager"],
  mergeDiver: ["owner", "manager"],
  certifyStudent: ["owner", "manager", "instructor"],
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
    "desk",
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
    "desk",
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
    "desk",
  ],
  refund: ["owner", "manager"],
  replyToReviews: ["owner", "manager"],
  retireMedicalRefusal: ["owner", "manager"],
  viewShopActivity: ["owner", "manager"],
  viewShopReports: ["owner", "manager"],
  grantTripCredit: ["owner", "manager"],
  followEveryCoursePulse: ["owner", "manager"],
  followTaughtCoursePulse: ["instructor"],
  recordDrysuitExperience: ["owner", "manager", "instructor", "assistant_instructor", "divemaster"],
  clearAnyDrysuitExperience: ["owner", "manager"],
  decideIncidentRecord: ["owner"],
  subscribeShopCalendar: ["owner", "manager"],
  demoMagicSignIn: ["owner"],
  seeWholeToday: ["owner", "manager"],
};

const TOLD: Record<Audience, readonly Role[]> = {
  seatSold: ["owner", "manager"],
  afterHoursPing: ["owner", "manager"],
  weeklyDigest: ["owner"],
};

const NOBODY_PASSES_WITHOUT_ROLES: readonly string[] = [];

function isPermission(value: string): value is Permission {
  return Object.hasOwn(PERMISSIONS, value);
}

function answer(permission: string, roles: readonly Role[] | undefined): boolean {
  if (!isPermission(permission)) throw new Error(`no row for ${permission}`);
  return can(roles, permission);
}

describe("who may do what", () => {
  it("has a row for every permission and a permission for every row", () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(MATRIX).sort());
  });

  it.each(Object.entries(MATRIX))("%s passes exactly its roles", (permission, roles) => {
    expect(ALL_ROLES.filter((role) => answer(permission, [role]))).toEqual(roles);
  });

  it("passes nobody without roles", () => {
    const passes = Object.keys(MATRIX).filter(
      (permission) => answer(permission, undefined) || answer(permission, []),
    );
    expect(passes).toEqual(NOBODY_PASSES_WITHOUT_ROLES);
  });

  it.each(Object.keys(MATRIX))("%s answers several roles as any one of them", (permission) => {
    for (const first of ALL_ROLES) {
      for (const second of ALL_ROLES) {
        expect(answer(permission, [first, second])).toBe(
          answer(permission, [first]) || answer(permission, [second]),
        );
      }
    }
  });
});

describe("who is told", () => {
  it("has a row here for every audience", () => {
    expect(Object.keys(AUDIENCES).sort()).toEqual(Object.keys(TOLD).sort());
  });

  it.each(["seatSold", "afterHoursPing", "weeklyDigest"] as const)(
    "%s is exactly its roles, any one of them enough",
    (audience) => {
      for (const first of ALL_ROLES) {
        for (const second of ALL_ROLES) {
          expect(isAmong([first, second], audience)).toBe(
            TOLD[audience].includes(first) || TOLD[audience].includes(second),
          );
        }
      }
      expect(isAmong([], audience)).toBe(false);
    },
  );
});
