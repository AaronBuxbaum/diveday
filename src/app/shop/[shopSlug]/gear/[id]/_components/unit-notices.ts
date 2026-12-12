import type { NoticeTone } from "@/components/ui/tone";
import type { StaffMessageKey } from "@/i18n/staff-messages";

export const NOTICES: Record<string, { tone: NoticeTone; key: StaffMessageKey }> = {
  updated: { tone: "success", key: "gear.notice.updated" },
  "service-logged": { tone: "success", key: "gear.notice.serviceLogged" },
  released: { tone: "success", key: "gear.notice.released" },
  returned: { tone: "success", key: "gear.notice.returned" },
  "checked-out": { tone: "success", key: "gear.notice.checkedOut" },
  "already-returned": { tone: "warning", key: "gear.notice.alreadyReturned" },
  "already-checked-out": { tone: "warning", key: "gear.notice.alreadyCheckedOut" },
  "not-found": { tone: "danger", key: "gear.notice.notFound" },
  // The refused delete. It renders beside the Delete control naming the
  // reservation that holds the unit; this banner is the fallback for the race
  // where that reservation was closed between the refusal and this render.
  "unit-held": { tone: "danger", key: "gear.notice.unitHeld" },
  invalid: { tone: "danger", key: "gear.notice.invalid" },
  "empty-label": { tone: "danger", key: "gear.notice.emptyLabel" },
  "duplicate-label": { tone: "danger", key: "gear.notice.duplicateLabel" },
  "invalid-date": { tone: "danger", key: "gear.notice.invalidDate" },
  "due-not-after-service": { tone: "danger", key: "gear.notice.dueNotAfterService" },
  "invalid-dives": { tone: "danger", key: "gear.notice.invalidDives" },
  "dives-need-a-date": { tone: "danger", key: "gear.notice.divesNeedADate" },
};

/**
 * **Which door a `?notice=` re-opens.**
 *
 * The three forms on this page open on request now, and a save redirects, so the form that earned
 * an outcome has to come back standing — otherwise a refused date is a banner at the top of the
 * page over a shut box the staffer has to find again. The banner still carries the words in every
 * case; this only decides which form is on screen beneath it.
 *
 * `service-logged` opens both the service door and the notes door because one
 * action (`recordGearServiceAction`) writes both, and the notice cannot say
 * which — the alternative is a second success code that means the same thing.
 */
export const SERVICE_NOTICES = new Set([
  "service-logged",
  "invalid-date",
  "due-not-after-service",
  "invalid-dives",
  "dives-need-a-date",
]);
/** A refused details save brings the form back standing, with the words. */
export const DETAILS_REFUSALS = new Set(["empty-label", "duplicate-label"]);
