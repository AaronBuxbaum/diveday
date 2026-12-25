/** A plain module: the server hosts pick what a code signs, so this cannot live in the client one. */

/** A course student's own forms, on the guest list. */
export const COURSE_FORMS_QR = {
  show: "trips.roster.courseForms.showQr",
  showFor: "trips.roster.courseForms.showQrFor",
  title: "trips.roster.courseForms.qrTitle",
  scan: "trips.roster.courseForms.qrScan",
  close: "trips.roster.courseForms.qrClose",
  loading: "trips.roster.courseForms.qrLoading",
  failed: "trips.roster.courseForms.qrFailed",
  guardian: null,
} as const;

/** A party's waivers, one guest after another. */
export const PARTY_WAIVERS_QR = {
  show: "trips.partyWaiverQueue.show",
  showFor: "trips.partyWaiverQueue.showFor",
  title: "trips.partyWaiverQueue.title",
  scan: "trips.partyWaiverQueue.scan",
  close: "trips.partyWaiverQueue.close",
  loading: "trips.partyWaiverQueue.loading",
  failed: "trips.partyWaiverQueue.failed",
  /** A minor's code waits on the desk saying a guardian is here to co-sign. */
  guardian: {
    check: "trips.partyWaiverQueue.guardianCheck",
    confirm: "trips.partyWaiverQueue.guardianConfirm",
  },
} as const;

/** One guest signing alone, never worded as a party. */
export const SOLO_WAIVER_QR = {
  ...PARTY_WAIVERS_QR,
  title: "trips.partyWaiverQueue.titleSolo",
  scan: "trips.partyWaiverQueue.scanSolo",
} as const;

/** What a QR code signs, as the message keys its button and dialog say. */
export type QrSigning = typeof COURSE_FORMS_QR | typeof PARTY_WAIVERS_QR | typeof SOLO_WAIVER_QR;
