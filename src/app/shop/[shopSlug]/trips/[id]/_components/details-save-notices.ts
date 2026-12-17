/**
 * The departure details form's save refusals (`editTrip`, `tripDetailsPatch`), spread into
 * `trip-notice-resolution.ts`'s `NOTICE_KEYS`.
 */
export const DETAILS_SAVE_NOTICES = {
  "safety-record-stale": { form: "safety-record", tone: "danger", key: "trips.safetyRecord.stale" },
  "details-finished": { form: "details", tone: "danger", key: "trips.notices.detailsFinished" },
  "end-before-start": { form: "details", tone: "danger", key: "trips.notices.endBeforeStart" },
  "days-out-of-order": { form: "details", tone: "danger", key: "trips.notices.daysOutOfOrder" },
  "capacity-below-booked": {
    form: "details",
    tone: "danger",
    key: "trips.notices.capacityBelowBooked",
    countKey: "trips.notices.capacityBelowBookedCount",
  },
  // A hull that is not this shop's live one: only a hand-built submission or a boat deleted in
  // another tab reaches it, so it reads as a plain refusal.
  "boat-not-found": { form: "details", tone: "danger", key: "trips.notices.boatNotFound" },
  // This form has no boat field, so the refusal has to name the hull's number — otherwise a staffer
  // is told they are over a limit they cannot see.
  "capacity-above-boat": {
    form: "details",
    tone: "danger",
    key: "trips.notices.capacityAboveBoat",
    countKey: "trips.notices.capacityAboveBoatCount",
  },
  // H-20261009-certificate-caps-seats: the hull's certificate is a ceiling too, and this form shows
  // neither number, so the refusal names the limit.
  "capacity-above-certificate": {
    form: "details",
    tone: "danger",
    key: "trips.notices.capacityAboveCertificate",
    countKey: "trips.notices.capacityAboveCertificateCount",
  },
  // The hull is in the yard on a day this departure holds it, named when the redirect carries it:
  // it need not be the day the departure leaves.
  "boat-out-of-service": {
    form: "details",
    tone: "danger",
    key: "trips.notices.boatOutOfService",
    onKey: "trips.notices.boatOutOfServiceOn",
  },
  "planned-dives-below-history": {
    form: "details",
    tone: "danger",
    key: "trips.notices.plannedDivesBelowHistory",
    countKey: "trips.notices.plannedDivesBelowHistoryCount",
  },
  "meeting-day-has-roll-call": {
    form: "details",
    tone: "danger",
    key: "trips.notices.meetingDayHasRollCall",
    countKey: "trips.notices.meetingDayHasRollCallCount",
  },
} as const;
