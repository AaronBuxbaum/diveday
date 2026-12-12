import type { TodayActionKind } from "@/lib/day/today-kinds";

/**
 * The chip that labels each row. Tone only — the word itself lives in
 * `src/i18n/today-labels.ts`'s `ACTION_KIND_KEYS`, so colour never carries the
 * meaning on its own (design/principles.md §6) and the label always comes
 * through `t()`.
 */
export const ACTION_KIND_META = {
  roll_call_missing_diver: { tone: "danger" },
  roll_call_missing_crew: { tone: "danger" },
  roll_call_unfinished: { tone: "danger" },
  roll_call_crew_unfinished: { tone: "danger" },
  // Warning, not danger, and on purpose: an unfinished dock count is missing
  // paperwork. Toning it the same as a diver who never came back is what
  // teaches crews to stop reading the red rows.
  roll_call_departure_open: { tone: "warning" },
  roll_call_not_started: { tone: "warning" },
  blocked_aboard: { tone: "danger" },
  medical_review: { tone: "danger" },
  medical_not_cleared: { tone: "danger" },
  readiness_unavailable: { tone: "danger" },
  identity: { tone: "danger" },
  certification: { tone: "warning" },
  requirements: { tone: "warning" },
  waiver: { tone: "warning" },
  instructor_missing: { tone: "warning" },
  // Same tone as instructor_missing, its fun-dive sibling: nobody is in the
  // water yet, but it is not paperwork either.
  uncrewed_departure: { tone: "warning" },
  uncrewed_course: { tone: "warning" },
  // Warning both: a clash is a roster that contradicts itself, not a person
  // somebody has said is missing — that is `roll_call_missing_crew`'s danger.
  boat_clash: { tone: "warning" },
  crew_clash: { tone: "warning" },
  crew_clash_sailed: { tone: "warning" },
  // Warning, as the staffing week draws it on the person's chip: informs,
  // never gates (ADR 20260902-crew-requests-and-blackouts).
  crew_away: { tone: "warning" },
  nitrox_gate: { tone: "warning" },
  high_wind_alert: { tone: "warning" },
  dive_prep: { tone: "neutral" },
  help_request: { tone: "neutral" },
  payment: { tone: "neutral" },
  email_delivery: { tone: "neutral" },
  seat_wanted: { tone: "neutral" },
  emergency_contact: { tone: "neutral" },
  // Neutral, not warning: the target binds nothing and this is advice, not a
  // problem (src/features/crew-and-boats/divemaster-ratio.ts).
  crew_below_target: { tone: "neutral" },
  stuck_payment_operation: { tone: "warning" },
  failed_photo_deletion: { tone: "warning" },
  owed_refund: { tone: "warning" },
  payment_dispute: { tone: "warning" },
  payments_restricted: { tone: "warning" },
  reviews_pending: { tone: "neutral" },
  // Neutral: somebody is waiting on an answer, which is the day's work
  // rather than a thing that has gone wrong.
  unanswered_messages: { tone: "neutral" },
  // Warning, not danger: a unit that is late is a phone call, not a diver in
  // the water. Due-back-today and a bench clock are ordinary counter work.
  gear_overdue: { tone: "warning" },
  gear_due_back: { tone: "neutral" },
  gear_service_due: { tone: "neutral" },
  // Danger: the kit for the worst minutes of the day is missing or lapsing on
  // a boat that sails today. It gates nothing — roll call and boarding go on —
  // but it is the one boat row nobody should scroll past.
  boat_safety_kit: { tone: "danger" },
  // Neutral while a paper is only coming due; danger once it has run out
  // (H-20261015-lapsed-boat-papers-loud); warning once kit the boat is meant to carry has.
  boat_papers_due: { tone: "neutral" },
  boat_papers_lapsed: { tone: "danger" },
  boat_safety_expired: { tone: "warning" },
  // Warning: something on the boat is wrong, and it informs, never gates.
  boat_snag: { tone: "warning" },
  // Warning: an account of a bad day is unfinished, not a person in danger.
  incident_report_unfiled: { tone: "warning" },
  // Warning: the shop gave its word on a day and the day has gone. Ready and
  // not collected is the customer's errand, not the shop's failure.
  work_order_late: { tone: "warning" },
  work_order_uncollected: { tone: "neutral" },
  staff_credential_due: { tone: "warning" },
  // Neutral, not warning: the shop is trading on a derived default that is
  // probably right. It wants confirming, not alarming about.
  units_unconfirmed: { tone: "neutral" },
  // Warning: a crew may reach for the card in the worst minute and find it empty.
  emergency_card_blank: { tone: "warning" },
  // Neutral: a mask waiting for its owner is not a problem.
  lost_items_waiting: { tone: "neutral" },
  // Neutral: a question about a size is not a problem, and a warning-toned row
  // asking whether to keep a wetsuit size would read as gear trouble.
  rental_fit_confirm: { tone: "neutral" },
} as const satisfies Record<TodayActionKind, { tone: "danger" | "warning" | "neutral" }>;
