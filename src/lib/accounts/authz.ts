/**
 * Role vocabulary and staff gating; `person_role` is built from ALL_ROLES. The proxy is the outer wall and
 * server code re-checks with requireStaffSession() (ADR-0006).
 */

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
  "diver",
] as const;

export type Role = (typeof ALL_ROLES)[number];

export function isRole(value: string): value is Role {
  return (ALL_ROLES as readonly string[]).includes(value);
}

export const STAFF_ROLES: readonly Role[] = [
  "owner",
  "manager",
  "instructor",
  "assistant_instructor",
  "divemaster",
  "captain",
  "crew",
];

export function isStaff(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => STAFF_ROLES.includes(role));
}

/** The full-shop export (contacts and complete medical answers) takes the accountable roles (ADR 20260722-full-shop-export). */
export function canExportShopData(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner" || role === "manager");
}

/** Bulk contact import, gated like the export (ADR 20260723-contact-importer). */
export function canImportShopData(roles: readonly Role[] | undefined): boolean {
  return canExportShopData(roles);
}

/** Owner reporting: revenue is owner-grade, so owner/manager (ADR 20260723-owner-reporting). */
export function canViewShopReports(roles: readonly Role[] | undefined): boolean {
  return canExportShopData(roles);
}

/**
 * Surfaces that are not every staff member's job (H-20260724-staff-role-reach, ADR 20260724-role-authorization):
 * money, legal templates, roster deletion and trip configuration (instructors too). The UI hides a control
 * its predicate refuses.
 */

/** Owner/manager gate shared by the money/policy/roster-deletion surfaces. */
function isOwnerOrManager(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner" || role === "manager");
}

/** Connect/disconnect Stripe, set the rental catalog and its prices. */
export function canManagePaymentSettings(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** The shop's WhatsApp sender: its credential sends as the business (ADR 20260802-whatsapp-cloud-api-per-shop). */
export function canManageMessagingSettings(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Manage staff access: it grants logins and role authority (ADR 20260726-staff-invite-accounts). */
export function canManageStaffAccounts(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Read why a crew member is away: the note can be personal. Its own gate so nothing widens it by
 * accident; `authz.test.ts` pins every exporter as a reader.
 */
export function canReadCrewAwayNote(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** What the shop pays DiveDay (ADR 20261007-subscription-billing): owner only, the business's vendor contract. */
export function canManageBilling(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner");
}

/** Send pre-connection history to an integration: owner only, since it posts into possibly closed books and cannot be recalled. */
export function canBackfillIntegrations(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner");
}

/** Read the shop's activity log (`src/db/day/shop-activity.ts`): staff named person by person, so owner/manager. */
export function canViewShopActivity(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Print a seat's dispute sheet: an attendance record leaving the shop on a money argument, so owner or
 * manager like {@link canRefund}. It carries no medical answer at any role.
 */
export function canExportDisputeSheet(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Issue or record a refund — money leaving the shop's account. */
export function canRefund(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Raise an invoice: money in is accountable work like refunds and pricing (ADR 20260803-invoicing-role-gate).
 * Voiding or re-sending an existing invoice stays open to any staff.
 */
export function canManageOrders(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Quote a private charter: pricing, so owner/manager; any staff may answer the request in words. */
export function canQuoteCharter(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Create or edit the shop's waiver template — the legal instrument itself. */
export function canManageWaiverTemplates(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Reach the shop's settings: every card there changes something shop-wide and lasting, so owner/manager
 * (H-20260724-staff-role-reach, ADR 20260724-role-authorization). Personal pages like `/me/calendar` are not under it.
 */
export function canManageShopSettings(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Each register carries its own gate (glossary "Register and setting"); today the same roles as settings. */
export function canManageBoats(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** The shop's trip tags ("kinds of day"): the vocabulary every departure wears. */
export function canManageTripTags(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** The pre-departure safety checklist's items: what the crew must tick before the boat leaves. */
export function canManageSafetyChecklist(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Edit the dive-site library: a site's gates decide who may buy a seat (`trip-admission.ts`), so owner/manager. */
export function canEditDiveSites(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Add a diver from staff search: every role, a captain included, since the dock may meet a walk-up.
 * Named so a role can be taken off it in one place. Removing or merging is owner/manager.
 */
export function canAddDiver(roles: readonly Role[] | undefined): boolean {
  return isStaff(roles);
}

/** Soft-delete a diver, which frees their email: owner/manager. */
export function canDeleteDiver(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Merge two diver records, which moves history: owner/manager. */
export function canMergeDiver(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Erase a diver (ADR 20260802-diver-data-erasure): owner only, stricter than `canDeleteDiver`, since
 * erasure is one-way and reduces what the shop can prove about a release.
 */
export function canErasePersonalData(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner");
}

/** Open a stored physician's evaluation. Why: `docs/engineering/code-notes/lib-accounts-authz.md`, "canReadMedicalClearanceDocument". */
export function canReadMedicalClearanceDocument(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Open a diver-sent doctor's form before the answer is recorded (ADR 20261024-diver-sent-doctors-form):
 * the roles that may record it (`isLiveStaff`). Every open is on the trail; narrows if recording narrows.
 */
export function canReadDiverMedicalForm(roles: readonly Role[] | undefined): boolean {
  return isStaff(roles);
}

/** Who reads a diver's whole medical questionnaire: owner or manager, like the export; others see flagged prompts. */
export function canReadMedicalAnswers(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Who reads a diver's answers to the shop's own questions: every staff role that can open the record.
 * Its own predicate; holds only while health questions stay on the standard questionnaire. Never the
 * roster, manifest, dispute sheet, or another bearer page.
 */
export function canReadShopAnswers(roles: readonly Role[] | undefined): boolean {
  return isStaff(roles);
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
  if (isOwnerOrManager(roles)) return true;
  return isStaff(roles) && scope.crewsDiversDeparture;
}

/** Every active shop staffer may print the packet with its medical alerts. */
export function canPrintMedicalAlerts(roles: readonly Role[] | undefined): boolean {
  return isStaff(roles);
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

/**
 * Retire a physician's refusal so the seat can take a fresh release: owner or manager. It lifts nothing
 * by itself; the diver stays blocked until a new release is signed and cleared.
 */
export function canRetireMedicalRefusal(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Read a diver's private recap pulse: owner or manager. Its own predicate because the form promises the
 * reader set (`recap.pulseAudience`); `authz.test.ts` pins it against that sentence in both locales.
 */
export function canReadPrivateRecapPulse(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** Answer a review in public: the shop's own voice, so owner or manager; moderation stays open to all staff. */
export function canReplyToReviews(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/**
 * Open a departure's incident export: owner only, tighter than the shop export. It assembles the
 * evidentiary record to hand outside the shop and stamps who generated it. The manifest stays open to crew.
 */
export function canExportIncidentRecord(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner");
}

/** Read every incident report (ADR 20261012-incident-reports); others read only their own. */
export function canReadEveryIncidentReport(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner" || role === "manager");
}

/**
 * Create or set a trip's admission requirements: instructors too, never captains, crew or divemasters.
 * Why: `docs/engineering/code-notes/lib-accounts-authz.md`, "canConfigureTrips".
 */
export function canConfigureTrips(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some(
    (role) => role === "owner" || role === "manager" || role === "instructor",
  );
}

/** Edit a course template: owner/manager; scheduling a session stays `canConfigureTrips`. */
export function canEditCourseTemplates(roles: readonly Role[] | undefined): boolean {
  return isOwnerOrManager(roles);
}

/** The day's weather call (ADR 20261009-day-weather-call): owner, manager or captain; a single blow-out stays open. */
export function canCallDayBlowout(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some((role) => role === "owner" || role === "manager" || role === "captain");
}

/**
 * Seat someone in the water past a missing card (ADR 20261007-participant-types): the roles that set a
 * trip's gate. The boarding gate still asks for the card.
 */
export function canOverrideCertBlock(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some(
    (role) => role === "owner" || role === "manager" || role === "instructor",
  );
}

/**
 * Overwrite a diver's stated rental fit (H-20260724-initial-gear-policy-sizing, ADR 20260724-gear-fit-fallback):
 * an in-water judgement call. Any staff may still substitute and flag for fitting.
 */
export function canOverrideGearRequest(roles: readonly Role[] | undefined): boolean {
  return (roles ?? []).some(
    (role) =>
      role === "owner" || role === "manager" || role === "instructor" || role === "divemaster",
  );
}

/** Which destination gates these roles pass, shared by nav, palette and tabs. */
export function staffDestinationGates(
  roles: readonly Role[] | undefined,
  shop: { hasBoatDiving: boolean } = { hasBoatDiving: true },
): StaffDestinationGates {
  return {
    waivers: canManageWaiverTemplates(roles),
    reports: canViewShopReports(roles),
    team: canManageStaffAccounts(roles),
    settings: canManageShopSettings(roles),
    boats: canManageBoats(roles) && shop.hasBoatDiving,
    tripTags: canManageTripTags(roles),
    safetyChecklist: canManageSafetyChecklist(roles),
  };
}
