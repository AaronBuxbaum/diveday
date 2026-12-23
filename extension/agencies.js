// The lookup pages this extension fills in, one per agency. The addresses are
// the ones the DiveDay app links to (src/features/certifications/agency-verification.ts), and
// src/lib/certifications/cert-check-extension.test.ts fails if they drift. `fields` lists
// what the form is filled with, in the order the agency's form asks for it.
// `dateFormat` is how a typed (not date-picker) birth-date box wants it.
// `origins`, on a lookup behind the shop's own sign-in, lists every host the
// lookup may be sent between and still be the signed-in site (background.js).

// PADI's own pages send pros to pro.padi.com (its sign-in page, its 2024
// member brochure, its member FAQ); pros.padi.com also answers. Either may
// send the tab to the other, so both are PADI's Pros' Site.
const PADI_ORIGINS = ["https://pro.padi.com", "https://pros.padi.com"];

// What the boxes of an agency's student form call themselves, as pattern sources: the page-side
// filler (fill-student.js) is handed them. No agency's real form has been seen, so every word here
// is a guess, and correcting one is an edit to this block alone. A box no pattern names stays empty.
const STUDENT_LABELS = {
  first: "\\b(first|given)\\s*name\\b",
  last: "\\b(last|family)\\s*name\\b|\\bsurname\\b",
  birth: "\\b(birthday|birth\\s*date|date\\s*of\\s*birth|dob)\\b",
  email: "\\be\\s?mail\\b",
};
const PADI_STUDENT_LABELS = {
  ...STUDENT_LABELS,
  certified:
    "\\b(certification|completion)\\s*date\\b|\\bdate\\s*(certified|completed|of\\s*(certification|completion))\\b",
};

globalThis.DiveDayCertCheck = Object.assign(globalThis.DiveDayCertCheck || {}, {
  AGENCIES: {
    // SSI is never searched or read: the staffer accepts SSI's terms and
    // presses its button (ssi-manual-fill), so `manual` keeps it out of `check`.
    ssi: {
      url: "https://my.divessi.com/online_diver_check",
      fields: ["name", "birthDate"],
      dateFormat: "YYYY-MM-DD",
      manual: true,
    },
    naui: {
      url: "https://www.naui.org/services/verify-diver-certification/",
      fields: ["name", "birthDate"],
      dateFormat: "MM/DD/YYYY",
    },
    sdi: {
      url: "https://www.tdisdi.com/cert-search/",
      fields: ["birthDate", "name"],
      dateFormat: "YYYY-MM-DD",
    },
    // TDI is SDI's technical side: one search, at the same address, for both.
    tdi: {
      url: "https://www.tdisdi.com/cert-search/",
      fields: ["birthDate", "name"],
      dateFormat: "YYYY-MM-DD",
    },
    gue: {
      url: "https://www.gue.com/verifycard",
      fields: ["number"],
      dateFormat: "YYYY-MM-DD",
    },
    cmas: {
      url: "https://portal.cmas.org/certifications",
      // The code when there is one; otherwise names and birth date.
      fields: ["number", "name", "birthDate"],
      dateFormat: "YYYY-MM-DD",
      either: true,
    },
    // DiveChek, on the PADI Pros' Site, behind the shop's own PADI sign-in:
    // the staffer's browser is already signed in, DiveDay never is. `signIn`
    // holds the filler and the service worker tighter (fill.js, background.js):
    // search boxes only, never a sign-in or account page, and only this
    // diver's lines come back. The address and the form are a best guess that
    // has not been tried against the live site (issue #2259).
    padi: {
      url: "https://pro.padi.com/divechek",
      origins: PADI_ORIGINS,
      fields: ["name", "birthDate"],
      dateFormat: "MM/DD/YYYY",
      signIn: true,
    },
  },
  // Where a course's cards are processed, by agency. PADI retired its Online
  // Processing Center for the Student Management Portal, at the address its own
  // pros' blog links. MySSI's address is a page of its own site that a search engine lists; that
  // the student form opens from it is a guess, since MySSI shows nothing without a sign-in.
  PROCESSING: {
    padi: {
      url: "https://pro.padi.com/smp",
      origins: PADI_ORIGINS,
      signIn: true,
      labels: PADI_STUDENT_LABELS,
    },
    ssi: { url: "https://my.divessi.com/mydivers", signIn: true, labels: STUDENT_LABELS },
  },
  // Where a course student's eLearning progress is read, by agency. PADI shows
  // it only to a professional signed in to the PADI Pros' Site, so this opens
  // the page in the staffer's own browser, where they already are; DiveDay
  // never holds that sign-in. The address and the search box are a best guess
  // that has not been tried against the live site (issue #2259): a page that
  // does not read as a result writes nothing.
  ELEARNING: {
    padi: {
      url: "https://pro.padi.com/",
      origins: PADI_ORIGINS,
      fields: ["email"],
      dateFormat: "YYYY-MM-DD",
      signIn: true,
    },
  },
});
