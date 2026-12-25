/**
 * Role vocabulary and staff gating; `person_role` is built from ALL_ROLES. The proxy is the outer wall and
 * server code re-checks with requireStaffSession() (ADR 20260824-migrate-staff-auth-to-better-auth).
 */

import { isOneOf } from "@/lib/platform/is-one-of";
import type { StaffDestinationGates } from "@/lib/platform/staff-destinations";
import type { EmergencyReadWindow } from "@/lib/safety/medical-alert";

export const ALL_ROLES = [
  "owner",
  "manager",
  "instructor",
  "assistant_instructor",
  "divemaster",
  "captain",
  "crew",
  "desk",
  "diver",
] as const;

export type Role = (typeof ALL_ROLES)[number];

export function isRole(value: string): value is Role {
  return isOneOf(ALL_ROLES, value);
}

export const CREWING_ROLES: readonly Role[] = [
  "owner",
  "manager",
  "instructor",
  "assistant_instructor",
  "divemaster",
  "captain",
  "crew",
];

export const STAFF_ROLES: readonly Role[] = [...CREWING_ROLES, "desk"];

/** The role a shop may never be left without, and the one a lookup of "whose shop" reads. */
export const SHOP_OWNER: Role = "owner";

export function mayCrew(roles: readonly string[]): boolean {
  return CREWING_ROLES.some((role) => roles.includes(role));
}

export function isStaff(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => STAFF_ROLES.includes(role));
}

const OWNER: readonly Role[] = ["owner"];
const OWNER_OR_MANAGER: readonly Role[] = ["owner", "manager"];
const COUNTER: readonly Role[] = ["owner", "manager", "desk"];
const TRIP_DEFINERS: readonly Role[] = ["owner", "manager", "instructor"];

/**
 * Who may do what in a shop (H-20260724-staff-role-reach, ADR 20260724-role-authorization): each
 * permission is the roles that hold it, and any one of them is enough. The UI hides a control its
 * permission refuses. Why each row: `docs/engineering/code-notes/lib-accounts-authz.md`.
 */
export const PERMISSIONS = {
  // ADR 20260722-full-shop-export
  exportShopData: OWNER_OR_MANAGER,
  // ADR 20260723-contact-importer
  importShopData: OWNER_OR_MANAGER,
  // ADR 20260723-owner-reporting
  viewShopReports: OWNER_OR_MANAGER,
  managePaymentSettings: OWNER_OR_MANAGER,
  // ADR 20260802-whatsapp-cloud-api-per-shop
  manageMessagingSettings: OWNER_OR_MANAGER,
  // ADR 20260726-staff-invite-accounts
  manageStaffAccounts: OWNER_OR_MANAGER,
  readCrewAwayNote: OWNER_OR_MANAGER,
  // ADR 20261007-subscription-billing
  manageBilling: OWNER,
  backfillIntegrations: OWNER,
  viewShopActivity: OWNER_OR_MANAGER,
  exportDisputeSheet: OWNER_OR_MANAGER,
  refund: OWNER_OR_MANAGER,
  // ADR 20260803-invoicing-role-gate
  manageOrders: COUNTER,
  quoteCharter: OWNER_OR_MANAGER,
  manageWaiverTemplates: OWNER_OR_MANAGER,
  manageShopSettings: OWNER_OR_MANAGER,
  manageBoats: OWNER_OR_MANAGER,
  manageTripTags: OWNER_OR_MANAGER,
  manageSafetyChecklist: OWNER_OR_MANAGER,
  editDiveSites: OWNER_OR_MANAGER,
  addDiver: STAFF_ROLES,
  deleteDiver: OWNER_OR_MANAGER,
  mergeDiver: OWNER_OR_MANAGER,
  // ADR 20260802-diver-data-erasure
  erasePersonalData: OWNER,
  readMedicalClearanceDocument: OWNER_OR_MANAGER,
  // ADR 20261024-diver-sent-doctors-form
  readDiverMedicalForm: STAFF_ROLES,
  readMedicalAnswers: OWNER_OR_MANAGER,
  readShopAnswers: STAFF_ROLES,
  printMedicalAlerts: STAFF_ROLES,
  retireMedicalRefusal: OWNER_OR_MANAGER,
  readPrivateRecapPulse: OWNER_OR_MANAGER,
  replyToReviews: OWNER_OR_MANAGER,
  // ADR 20260804-incident-export-owner-gate
  exportIncidentRecord: OWNER,
  // ADR 20261012-incident-reports
  readEveryIncidentReport: OWNER_OR_MANAGER,
  configureTrips: TRIP_DEFINERS,
  editCourseTemplates: OWNER_OR_MANAGER,
  // ADR 20261009-day-weather-call
  callDayBlowout: ["owner", "manager", "captain"],
  // ADR 20261007-participant-types
  overrideCertBlock: TRIP_DEFINERS,
  // ADR 20260724-gear-fit-fallback
  overrideGearRequest: ["owner", "manager", "instructor", "divemaster"],
  grantTripCredit: OWNER_OR_MANAGER,
  followEveryCoursePulse: OWNER_OR_MANAGER,
  followTaughtCoursePulse: ["instructor"],
  recordDrysuitExperience: ["owner", "manager", "instructor", "assistant_instructor", "divemaster"],
  clearAnyDrysuitExperience: OWNER_OR_MANAGER,
  decideIncidentRecord: OWNER,
  subscribeShopCalendar: OWNER_OR_MANAGER,
  demoMagicSignIn: OWNER,
  seeWholeToday: OWNER_OR_MANAGER,
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;
export type PermissionList = readonly [Permission, ...Permission[]];

export function can(roles: readonly Role[] | null | undefined, permission: Permission): boolean {
  const holders: readonly Role[] = PERMISSIONS[permission];
  return (roles ?? []).some((role) => holders.includes(role));
}

/** Who is told something unless they say otherwise. Not a permission: nothing here opens a door. */
export const AUDIENCES = {
  seatSold: OWNER_OR_MANAGER,
  afterHoursPing: OWNER_OR_MANAGER,
  weeklyDigest: OWNER,
} as const satisfies Record<string, readonly Role[]>;

export type Audience = keyof typeof AUDIENCES;

export function isAmong(roles: readonly Role[], audience: Audience): boolean {
  const told: readonly Role[] = AUDIENCES[audience];
  return roles.some((role) => told.includes(role));
}

/**
 * Who reads a medical alert's text (glossary *Medical alert for the crew*): owner and manager always;
 * others only for a diver on a departure a live owner or manager crewed them on (`trip_assignments`).
 * `crewsDiversDeparture` is the caller's answer. Never a bearer page but the diver's own, the dispute
 * sheet, or the public site.
 */
export function canReadMedicalAlert(
  roles: readonly Role[] | undefined,
  scope: { crewsDiversDeparture: boolean },
): boolean {
  if ((roles ?? []).some((role) => OWNER_OR_MANAGER.includes(role))) return true;
  return isStaff(roles) && scope.crewsDiversDeparture;
}

/**
 * Emergency read when {@link canReadMedicalAlert} refuses (H-20261023-medical-alert-for-the): any active
 * staffer, only within `emergencyReadWindow` of the trip's days. Every read is loud on the trail and in
 * the Monday email. Never a bearer page or offline copy.
 */
export function canEmergencyReadMedicalAlert(
  roles: readonly Role[] | undefined,
  scope: { window: EmergencyReadWindow },
): boolean {
  return isStaff(roles) && scope.window === "open";
}

/** Which destination gates these roles pass, shared by nav, palette and tabs. */
export function staffDestinationGates(
  roles: readonly Role[] | undefined,
  shop: { hasBoatDiving: boolean } = { hasBoatDiving: true },
): StaffDestinationGates {
  return {
    waivers: can(roles, "manageWaiverTemplates"),
    reports: can(roles, "viewShopReports"),
    team: can(roles, "manageStaffAccounts"),
    settings: can(roles, "manageShopSettings"),
    boats: can(roles, "manageBoats") && shop.hasBoatDiving,
    tripTags: can(roles, "manageTripTags"),
    safetyChecklist: can(roles, "manageSafetyChecklist"),
  };
}
