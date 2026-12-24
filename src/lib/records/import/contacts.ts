import type { SizedRentalKind } from "@/lib/gear/rentals";
import { isPlausibleDateOfBirth } from "@/lib/people/age";
import { toEmailOrNull } from "@/lib/people/email";
import { unguardFormula } from "@/lib/platform/csv-formula";
import { trimmedOrNull } from "@/lib/platform/text";
import { partitionImportRows } from "@/lib/records/import-identity";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import {
  cardNumber,
  isTechnicalCertName,
  isTrueish,
  normalizeAgency,
  normalizeLevel,
  normalizeSpecialty,
  parseCardDate,
  saysNotVerified,
  specialtiesNamed,
} from "./cards";
import { EMAIL_SHAPE, echoedCell, fitSize, freeText } from "./cells";
import { parseCsv, widestRow } from "./csv";
import {
  type ImportAgency,
  type ImportField,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CELL_LENGTH,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
} from "./fields";
import {
  assistedLevel,
  type ImportAssist,
  type ManualImportMapping,
  mapImportHeaders,
} from "./mapping";
import {
  importedPaymentDirection,
  importedPaymentHistoryDedupeKey,
  priorVisitDedupeKey,
} from "./payments";
import type {
  ImportIssue,
  PreparedBookingAfterToday,
  PreparedCardStatus,
  PreparedCert,
  PreparedImport,
  PreparedImportedPaymentHistory,
  PreparedNitrox,
  PreparedRow,
  PreparedSpecialty,
  PreparedVisit,
  PreparedWaiver,
} from "./types";

/**
 * What one row's booking files as: a prior visit when its date is the shop's
 * today or earlier, a booking after today when it is later (listed in the
 * preview, written nowhere), or nothing with an issue when the date is
 * missing or unreadable. Issues are pushed onto the row's own list.
 */
function fileBooking(
  booking: {
    visitDateRaw: string | null;
    visitTitle: string | null;
    visitStatus: string | null;
    visitAmount: string | null;
    visitReference: string | null;
    namesAVisit: boolean;
  },
  {
    sourceLabel,
    today,
    issues,
  }: { sourceLabel: string | null; today: CalendarDate; issues: ImportIssue[] },
): { visit: PreparedVisit | null; bookingAfterToday: PreparedBookingAfterToday | null } {
  const { visitDateRaw, visitTitle, visitStatus, visitAmount, visitReference, namesAVisit } =
    booking;
  let visit: PreparedVisit | null = null;
  let bookingAfterToday: PreparedBookingAfterToday | null = null;
  if (visitDateRaw) {
    const parsed = parseCardDate(visitDateRaw);
    if (!parsed) {
      issues.push({
        level: "warning",
        code: "visit_date_unreadable",
        params: { value: echoedCell(visitDateRaw) },
      });
    } else if (parsed.date > today) {
      // Sold in the old system for a day that has not come: not a visit,
      // and not a seat here. Listed in the preview, written nowhere.
      bookingAfterToday = {
        bookedFor: parsed.date,
        title: visitTitle,
        sourceReference: visitReference,
      };
    } else {
      const visitedOn = parsed.date;
      visit = {
        visitedOn,
        title: visitTitle,
        statusLabel: visitStatus,
        amountLabel: visitAmount,
        sourceLabel,
        sourceReference: visitReference,
        dedupeKey: priorVisitDedupeKey({
          visitedOn,
          title: visitTitle,
          amountLabel: visitAmount,
          sourceReference: visitReference,
        }),
      };
      if (!visitReference) {
        issues.push({
          level: "info",
          code: "visit_no_reference",
        });
      }
    }
  } else if (namesAVisit) {
    issues.push({
      level: "warning",
      code: "visit_no_date",
    });
  }
  return { visit, bookingAfterToday };
}

/**
 * A row's claim of a prior waiver acceptance (ADR 20260724-import-waiver-acceptance):
 * a truthy `waiver_accepted` says the diver already accepted a waiver, and its
 * medical clearance, at the prior shop. A signed date is kept only when it is
 * a real calendar date; an unparseable one is dropped with a note rather than
 * silently misdating legal evidence. A date after the shop's today refuses the
 * claim outright: a dd/mm system's 3 December for 12 March
 * would otherwise stand until next December and outrank a referral the diver
 * gives meanwhile, and dating it today instead would invent a signature nobody
 * gave.
 */
function waiverClaim(
  cell: (field: ImportField) => string | undefined,
  {
    today,
    sourceLabel,
    issues,
  }: { today: CalendarDate; sourceLabel: string | null; issues: ImportIssue[] },
): PreparedWaiver | null {
  if (!isTrueish(cell("waiver_accepted"))) return null;
  const signedAtRaw = trimmedOrNull(cell("waiver_signed_at"));
  let signedAt: string | null = null;
  if (signedAtRaw && isValidCalendarDate(signedAtRaw)) {
    if (signedAtRaw > today) {
      issues.push({
        level: "error",
        code: "waiver_date_future",
        params: { value: echoedCell(signedAtRaw) },
      });
      return null;
    }
    signedAt = signedAtRaw;
  } else if (signedAtRaw) {
    issues.push({
      level: "warning",
      code: "waiver_date_invalid",
      params: { value: echoedCell(signedAtRaw) },
    });
  }
  issues.push({ level: "info", code: "waiver_imported" });
  return {
    signedAt,
    sourceLabel,
    documentUrl: trimmedOrNull(cell("waiver_document_url")),
    medicalDocumentUrl: trimmedOrNull(cell("medical_document_url")),
  };
}

type ContactImportOptions = {
  today: CalendarDate;
  assist?: ImportAssist;
  manual?: ManualImportMapping;
};

function specialtyCards(
  cell: (field: ImportField) => string | undefined,
  {
    levelRaw,
    certNumber,
    agency,
    agencyKnown,
    sourceLabel,
    cardStatus,
    issues,
  }: {
    levelRaw: string | null;
    certNumber: string | null;
    agency: ImportAgency;
    agencyKnown: boolean;
    sourceLabel: string | null;
    cardStatus: PreparedCardStatus;
    issues: ImportIssue[];
  },
) {
  const specialtyRaw = trimmedOrNull(cell("specialty"));
  // A specialty column, or a level/certification column that names one ("PADI
  // Deep Diver") — the shape a rival's certification export actually takes, one
  // row per card (ADR 20260725-import-specialty-cards).
  const specialtySource = specialtyRaw ?? (normalizeSpecialty(levelRaw) ? levelRaw : null);
  // An agency number identifies the *diver*, not the card: a PADI diver's Deep
  // and Wreck cards carry the same PADI number (glossary — "C-card"). So a
  // specialty column legitimately uses this row's card number when it has no
  // number column of its own, and a cell naming two specialties becomes two
  // cards under that one number — a specialty card is keyed on the specialty
  // as well, and each lands with its gate held either way.
  const specialtyNumber =
    cardNumber(trimmedOrNull(cell("specialty_certification_number"))) ?? certNumber;
  const namedSpecialties = specialtiesNamed(specialtySource);
  const specialties: PreparedSpecialty[] = [];
  if (specialtySource && namedSpecialties.length === 0) {
    issues.push({
      level: "warning",
      code: "specialty_not_gated",
      params: { specialty: specialtySource ?? undefined },
    });
  } else if (namedSpecialties.length > 0) {
    if (!specialtyNumber) {
      issues.push({
        level: "warning",
        code: "specialty_no_card_number",
        params: { specialty: specialtySource ?? undefined },
      });
    } else {
      for (const named of namedSpecialties) {
        specialties.push({
          agency,
          specialty: named,
          identifier: specialtyNumber,
          sourceLabel,
          status: cardStatus,
        });
      }
      issues.push({
        level: "info",
        code:
          cardStatus === "verified" ? "specialty_imported_verified" : "specialty_imported_pending",
        params: { count: namedSpecialties.length },
      });
      if (!agencyKnown) {
        issues.push({
          level: "info",
          code: "agency_unrecognized",
        });
      }
    }
  }
  return { specialtySource, specialties };
}

function ladderCard({
  levelRaw,
  specialtySource,
  assist,
  certNumber,
  agency,
  agencyKnown,
  sourceLabel,
  cardStatus,
  issues,
}: {
  levelRaw: string | null;
  specialtySource: string | null;
  assist: ImportAssist | undefined;
  certNumber: string | null;
  agency: ImportAgency;
  agencyKnown: boolean;
  sourceLabel: string | null;
  cardStatus: PreparedCardStatus;
  issues: ImportIssue[];
}): PreparedCert | null {
  let cert: PreparedCert | null = null;
  // A level column that names a specialty is never *also* read as a ladder
  // rung — whether or not that is where this row's specialty came from. The
  // test has to be on what the column says, not on which column won above: a
  // row carrying `specialty` = "Deep" *and* `certification_level` =
  // "Advanced Wreck Diver" would otherwise file a technical wreck rating as a
  // verified Advanced Open Water card, which clears its gate on the spot.
  const levelNamesSpecialty = specialtiesNamed(levelRaw).length > 0;
  if (levelRaw && levelNamesSpecialty && specialtySource !== levelRaw) {
    issues.push({
      level: "warning",
      code: "level_names_specialty",
      params: { level: levelRaw },
    });
  }
  if (levelRaw && !levelNamesSpecialty) {
    const known = normalizeLevel(levelRaw);
    const level = known ?? assistedLevel(assist, levelRaw);
    const levelStatus: PreparedCardStatus = known ? cardStatus : "pending";
    if (!level && isTechnicalCertName(levelRaw)) {
      // Named separately from the generic "isn't a level" note, because this is
      // the case a shop would otherwise assume came across: it looks like a
      // rung ("Advanced Nitrox"), and it used to import as one.
      issues.push({
        level: "warning",
        code: "level_is_technical",
        params: { level: levelRaw },
      });
    } else if (!level) {
      issues.push({
        level: "warning",
        code: "level_not_gated",
        params: { level: levelRaw },
      });
    } else if (!certNumber) {
      issues.push({
        level: "warning",
        code: "level_no_card_number",
        params: { level: levelRaw },
      });
    } else {
      cert = {
        agency,
        level,
        identifier: certNumber,
        sourceLabel,
        status: levelStatus,
      };
      issues.push({
        level: "info",
        code: levelStatus === "verified" ? "cert_imported_verified" : "cert_imported_pending",
      });
      if (!agencyKnown) {
        issues.push({
          level: "info",
          code: "agency_unrecognized",
        });
      }
    }
  }
  return cert;
}

function nitroxCard(
  cell: (field: ImportField) => string | undefined,
  {
    numberMapped,
    agency,
    sourceLabel,
    nitroxStatus,
    issues,
  }: {
    numberMapped: boolean;
    agency: ImportAgency;
    sourceLabel: string | null;
    nitroxStatus: PreparedCardStatus;
    issues: ImportIssue[];
  },
): PreparedNitrox | null {
  let nitrox: PreparedNitrox | null = null;
  if (isTrueish(cell("nitrox_certified")) || numberMapped) {
    const flagged =
      isTrueish(cell("nitrox_certified")) ||
      Boolean(trimmedOrNull(cell("nitrox_certification_number")));
    const nitroxNumber = cardNumber(trimmedOrNull(cell("nitrox_certification_number")));
    if (flagged && nitroxNumber) {
      nitrox = { agency, identifier: nitroxNumber, sourceLabel, status: nitroxStatus };
      issues.push({
        level: "info",
        // Split the same way the level and specialty cards are, and for the
        // same reason: `nitroxStatus` follows the source file's own
        // verification column, so a row it calls unverified lands `pending` —
        // which `nitroxBlocker` answers `nitrox_pending` to. One code for
        // both told a staffer the card arrived verified when it had not.
        code: nitroxStatus === "verified" ? "nitrox_imported_verified" : "nitrox_imported_pending",
      });
    } else if (flagged) {
      issues.push({
        // `warning`, like `level_no_card_number` beside it and for the same
        // reason: the source claimed a card and none came across. A diver
        // whose old system called them nitrox-certified arrives with no
        // nitrox card at all, and a nitrox-required departure holds them —
        // which a staffer only learns in time if this row is not filed under
        // the notes they skim.
        level: "warning",
        code: "nitrox_no_card_number",
      });
    }
  }
  return nitrox;
}

function rowSizes(cell: (field: ImportField) => string | undefined, issues: ImportIssue[]) {
  const declinedSizes: { kind: SizedRentalKind; value: string }[] = [];
  const sizeCell = (field: ImportField, kind: SizedRentalKind) => {
    const raw = trimmedOrNull(cell(field));
    const held = fitSize(raw);
    if (raw && !held) {
      // Kept, not only reported. The preview is the only place this value has
      // ever been shown, and it is gone the moment the staffer confirms.
      declinedSizes.push({ kind, value: echoedCell(raw) });
      // The column, then as much of its value as identifies the row
      // (`echoedCell`): every sibling warning here names its field, and a
      // row with three unusable size cells otherwise reads as one sentence
      // said three times with nothing to act on.
      issues.push({
        level: "warning",
        code: "size_too_long",
        params: { field, value: echoedCell(raw) },
      });
    }
    return held;
  };
  // Each size describes its own piece; importing never substitutes one for another.
  const bcdCell = sizeCell("bcd_size", "bcd");
  const wetsuitCell = sizeCell("wetsuit_size", "wetsuit");
  const bootCell = sizeCell("boot_size", "boots");
  const finCell = sizeCell("fin_size", "fins");
  const sizes = {
    bcdSize: bcdCell,
    wetsuitSize: wetsuitCell,
    bootSize: bootCell,
    finSize: finCell,
  };
  return { sizes, declinedSizes };
}

function dateOfBirthFrom(
  cell: (field: ImportField) => string | undefined,
  issues: ImportIssue[],
): string | null {
  let dateOfBirth: string | null = null;
  const dobRaw = trimmedOrNull(cell("date_of_birth"));
  if (dobRaw) {
    if (isValidCalendarDate(dobRaw) && isPlausibleDateOfBirth(dobRaw)) {
      dateOfBirth = dobRaw;
    } else {
      issues.push({
        level: "warning",
        code: "dob_invalid",
        params: { value: echoedCell(dobRaw) },
      });
    }
  }
  return dateOfBirth;
}

function paymentHistoryFrom(
  cell: (field: ImportField) => string | undefined,
  {
    visitDateRaw,
    visitTitle,
    visitStatus,
    visitAmount,
    visitReference,
    namesAVisit,
    sourceLabel,
    issues,
  }: {
    visitDateRaw: string | null;
    visitTitle: string | null;
    visitStatus: string | null;
    visitAmount: string | null;
    visitReference: string | null;
    namesAVisit: boolean;
    sourceLabel: string | null;
    issues: ImportIssue[];
  },
): PreparedImportedPaymentHistory | null {
  let paymentHistory: PreparedImportedPaymentHistory | null = null;
  const paymentDateRaw = trimmedOrNull(cell("payment_date"));
  const paymentStatus = freeText(trimmedOrNull(cell("payment_status"))) ?? visitStatus;
  const paymentAmount = freeText(trimmedOrNull(cell("payment_amount"))) ?? visitAmount;
  const paymentCurrency = freeText(trimmedOrNull(cell("payment_currency")));
  const paymentDirectionLabel = freeText(trimmedOrNull(cell("payment_direction")));
  const paymentReference = freeText(trimmedOrNull(cell("payment_reference")));
  const receiptReference = freeText(trimmedOrNull(cell("receipt_reference")));
  const receiptDocumentUrl = trimmedOrNull(cell("receipt_document_url"));
  const stripeReference = freeText(trimmedOrNull(cell("stripe_reference")));
  const direction = importedPaymentDirection({
    directionLabel: paymentDirectionLabel,
    statusLabel: paymentStatus,
    amountLabel: paymentAmount,
  });
  const namesFinancialEvidence = Boolean(
    paymentAmount ||
      paymentReference ||
      receiptReference ||
      receiptDocumentUrl ||
      stripeReference ||
      (paymentStatus && direction !== "unknown") ||
      paymentDirectionLabel,
  );
  if (namesFinancialEvidence) {
    const occurredOnRaw = paymentDateRaw ?? visitDateRaw;
    if (!occurredOnRaw) {
      // A generic booking row already has its own visit_no_date note. Avoid
      // showing that same missing input twice; an explicitly financial row
      // still gets the financial-history explanation it needs.
      if (!namesAVisit) {
        issues.push({ level: "warning", code: "payment_history_no_date" });
      }
    } else {
      const parsed = parseCardDate(occurredOnRaw);
      if (!parsed) {
        // Same courtesy for a shared booking date: the visit warning already
        // says it could not be read. A dedicated payment date gets its own
        // precise warning instead.
        if (occurredOnRaw !== visitDateRaw || !namesAVisit) {
          issues.push({
            level: "warning",
            code: "payment_history_date_unreadable",
            params: { value: echoedCell(occurredOnRaw) },
          });
        }
      } else {
        const occurredOn = parsed.date;
        paymentHistory = {
          occurredOn,
          direction,
          title: visitTitle,
          statusLabel: paymentStatus,
          amountLabel: paymentAmount,
          currencyLabel: paymentCurrency,
          paymentReference,
          receiptReference,
          receiptDocumentUrl,
          sourceLabel,
          sourceReference: visitReference,
          stripeReference,
          dedupeKey: importedPaymentHistoryDedupeKey({
            occurredOn,
            direction,
            title: visitTitle,
            statusLabel: paymentStatus,
            amountLabel: paymentAmount,
            paymentReference,
            receiptReference,
            receiptDocumentUrl,
            sourceReference: visitReference,
            stripeReference,
          }),
        };
      }
    }
  }
  return paymentHistory;
}

// length-ok: over the limit when the rule was set
export function prepareContactImport(
  text: string,
  /**
   * `today` is the shop's calendar day, read from the clock in the shop's
   * timezone by the caller: a booking dated after it has not sailed, so it is
   * never filed as a visit. `assist` is a Claude assist's mapping for the
   * headers no alias claims (see {@link ImportAssist}).
   */
  { today, assist, manual }: ContactImportOptions,
): PreparedImport {
  const empty: PreparedImport = {
    mapping: [],
    unmappedColumns: [],
    ignoredMedicalColumns: [],
    rows: [],
    totals: {
      total: 0,
      importable: 0,
      merged: 0,
      skipped: 0,
      withCard: 0,
      withSpecialty: 0,
      withNitrox: 0,
      withWaiver: 0,
      withVisit: 0,
      bookingsAfterToday: 0,
      withPaymentHistory: 0,
      withNotes: 0,
    },
    fatal: null,
  };
  const byteLength = new TextEncoder().encode(text).length;
  if (byteLength > MAX_IMPORT_BYTES) {
    const limitMb = (MAX_IMPORT_BYTES / (1024 * 1024)).toFixed(0);
    return { ...empty, fatal: { code: "file_too_large", params: { limitMb } } };
  }
  const grid = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ""));
  const [headers] = grid;
  if (!headers) return { ...empty, fatal: { code: "file_empty" } };

  const bodyRows = grid.slice(1);
  if (widestRow(grid) > MAX_IMPORT_COLUMNS) {
    return {
      ...empty,
      fatal: {
        code: "too_many_columns",
        params: { count: widestRow(grid), limit: MAX_IMPORT_COLUMNS },
      },
    };
  }
  if (bodyRows.length > MAX_IMPORT_ROWS) {
    return {
      ...empty,
      fatal: {
        code: "too_many_rows",
        params: { count: bodyRows.length, limit: MAX_IMPORT_ROWS },
      },
    };
  }
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r];
    if (row?.some((cell) => cell.length > MAX_IMPORT_CELL_LENGTH)) {
      return {
        ...empty,
        fatal:
          r === 0
            ? { code: "cell_too_long_header", params: { limit: MAX_IMPORT_CELL_LENGTH } }
            : { code: "cell_too_long_row", params: { row: r, limit: MAX_IMPORT_CELL_LENGTH } },
      };
    }
  }

  const { mapping, unmappedColumns, ignoredMedicalColumns, assistedCards, manuallyMapped } =
    mapImportHeaders(headers, assist, manual);

  const indexOf = (field: ImportField) =>
    mapping.find((entry) => entry.field === field)?.columnIndex ?? -1;
  const at = (cells: string[], field: ImportField): string | undefined => {
    const index = indexOf(field);
    if (index < 0) return undefined;
    const cell = cells[index];
    // `parseCsv` made every carriage return a line feed, and an export guards a cell opening on
    // one as `'\r`: put it back so the guard is still recognised.
    return cell === undefined ? undefined : unguardFormula(cell.replace(/^'\n/, "'\r"));
  };

  const hasIdentity =
    indexOf("full_name") >= 0 || indexOf("first_name") >= 0 || indexOf("last_name") >= 0;
  if (!hasIdentity) {
    return {
      ...empty,
      mapping,
      unmappedColumns,
      ignoredMedicalColumns,
      fatal: { code: "no_name_column" },
    };
  }

  // email → the row number that brought that diver in, so a later row carrying
  // the same email can say which row it merges into.
  const seenEmails = new Map<string, number>();
  const rows: PreparedRow[] = bodyRows.map((cells, bodyIndex) => {
    const rowNumber = bodyIndex + 1;
    const issues: ImportIssue[] = [];
    const cell = (field: ImportField) => at(cells, field);

    const full = trimmedOrNull(at(cells, "full_name"));
    const first = trimmedOrNull(at(cells, "first_name"));
    const last = trimmedOrNull(at(cells, "last_name"));
    const fullName = full ?? [first, last].filter(Boolean).join(" ").trim();

    let email = toEmailOrNull(at(cells, "email"));
    if (email) {
      if (!EMAIL_SHAPE.test(email)) {
        issues.push({
          level: "warning",
          code: "email_invalid",
          params: { email },
        });
        email = null;
      }
    }

    // Row-level provenance: the prior shop/system this record came from, if the
    // file named one. Shared by the card, nitrox card, and waiver record so an
    // imported card is stamped with where the shop verified it before.
    const sourceLabel = trimmedOrNull(at(cells, "waiver_source_name"));

    // The prior system's own verification column, when it has one. A card only
    // lands `verified` on the premise that the shop's system already checked it
    // (ADR 20260724-import-verified-cards) — where the file says outright that it
    // hadn't, that premise is gone and the card is a claim for staff to review.
    const statusRaw = at(cells, "certification_status");
    const sourceSaysUnverified = saysNotVerified(statusRaw);
    if (sourceSaysUnverified) {
      issues.push({
        level: "warning",
        code: "card_marked_unverified",
        params: { status: trimmedOrNull(statusRaw) ?? "" },
      });
    }
    const cardStatus: PreparedCardStatus =
      sourceSaysUnverified || assistedCards ? "pending" : "verified";
    // Same answer for every card kind on the row: only the source's own status
    // can downgrade one.
    const nitroxStatus: PreparedCardStatus = cardStatus;

    const levelRaw = trimmedOrNull(at(cells, "certification_level"));
    const certNumber = cardNumber(trimmedOrNull(at(cells, "certification_number")));
    const { agency, recognized: agencyKnown } = normalizeAgency(at(cells, "certification_agency"));
    const { specialtySource, specialties } = specialtyCards(cell, {
      levelRaw,
      certNumber,
      agency,
      agencyKnown,
      sourceLabel,
      cardStatus,
      issues,
    });

    // Certification: imported as verified-and-flagged, and only with a real card
    // number (ADR 20260724-import-verified-cards). The prior system already
    // checked it; DiveDay trusts that, marks it imported, and surfaces a one-tap
    // staff confirm rather than re-capturing it as an unverified claim.
    const cert = ladderCard({
      levelRaw,
      specialtySource,
      assist,
      certNumber,
      agency,
      agencyKnown,
      sourceLabel,
      cardStatus,
      issues,
    });

    // Nitrox: imported as a verified-and-flagged card, and only against a real
    // card number. Enriched-air fills read the verified card; the imported
    // marker keeps it distinguishable and fills are still re-checked at fill time.
    const nitrox = nitroxCard(cell, {
      numberMapped: indexOf("nitrox_certification_number") >= 0,
      agency,
      sourceLabel,
      nitroxStatus,
      issues,
    });

    // Bounded here, at the one door values enter by, rather than at each of the
    // three forms that read them back out (`fitSize`). A declined
    // size raises a `warning` naming its column and quoting the head of the
    // cell: the staffer running the import is the one person who can read it
    // and set the size by hand, and this is the moment they are looking.
    const { sizes, declinedSizes } = rowSizes(cell, issues);

    const waiver = manuallyMapped
      ? null
      : waiverClaim((field) => at(cells, field), { today, sourceLabel, issues });

    // Date of birth, if the file carries one. Dropped rather than guessed when
    // it isn't a real calendar date or isn't plausible: the column feeds a
    // course minimum-age gate, and a garbage year there is worse than the blank
    // the gate already fails open on.
    const dateOfBirth = dateOfBirthFrom(cell, issues);

    // A visit the diver made at the prior shop (ADR 20260725-import-prior-visits).
    // Kept only when the row carries a date we can actually read: a visit with
    // no date can't be placed on a timeline, and inventing one — today, the
    // import date, the middle of the file's range — would put a diver in the
    // water on a day nobody claimed. `parseCardDate` is reused deliberately, so
    // a shop's US-locale bookings export reads the same way its certification
    // export does rather than growing a second date dialect.
    const visitDateRaw = trimmedOrNull(at(cells, "visit_date"));
    const visitTitle = freeText(trimmedOrNull(at(cells, "visit_title")));
    const visitStatus = freeText(trimmedOrNull(at(cells, "visit_status")));
    const visitAmount = freeText(trimmedOrNull(at(cells, "visit_amount")));
    const visitReference = freeText(trimmedOrNull(at(cells, "visit_reference")));
    const namesAVisit = Boolean(
      visitDateRaw || visitTitle || visitStatus || visitAmount || visitReference,
    );
    const { visit, bookingAfterToday } = fileBooking(
      { visitDateRaw, visitTitle, visitStatus, visitAmount, visitReference, namesAVisit },
      { sourceLabel, today, issues },
    );

    // Financial source evidence is deliberately built separately from the
    // prior visit above. A booking can remain a useful visit even where no
    // payment settled, and a receipt can be useful financial history even
    // where the old system had no usable booking record. The one safe fallback
    // is its booking date/title/status/amount, which lets a conventional sales
    // export contribute a clearly labelled, unverified source payment without
    // creating a local order.
    const paymentHistory = paymentHistoryFrom(cell, {
      visitDateRaw,
      visitTitle,
      visitStatus,
      visitAmount,
      visitReference,
      namesAVisit,
      sourceLabel,
      issues,
    });

    let action: PreparedRow["action"] = "import";
    let mergedIntoRow: number | null = null;
    if (!fullName) {
      issues.push({ level: "error", code: "no_name" });
      action = "skip";
    } else if (email && seenEmails.has(email)) {
      // The same diver, not a duplicate to throw away: a certification export
      // lists one row per card, so this is how a diver's second and third cards
      // arrive. Their evidence lands on the diver row 1 brought in; contact
      // fields are left as row 1 gave them.
      action = "merge";
      mergedIntoRow = seenEmails.get(email) ?? null;
      issues.push({
        level: "info",
        code: "merged_duplicate",
        params: { row: mergedIntoRow ?? undefined, email },
      });
    }
    if (action === "import" && email) seenEmails.set(email, rowNumber);
    if (action === "import" && !email) {
      // Matching and de-duping are email-only, so an email-less row always comes
      // in as a fresh record and a later re-import can't find it to update. Say
      // so rather than let the "matched by email" promise overstate the case.
      issues.push({
        level: "info",
        code: "no_email_new_record",
      });
    }

    return {
      rowNumber,
      fullName,
      email,
      phone: trimmedOrNull(at(cells, "phone")),
      dateOfBirth,
      emergencyContactName: trimmedOrNull(at(cells, "emergency_contact_name")),
      emergencyContactPhone: trimmedOrNull(at(cells, "emergency_contact_phone")),
      diveInsurance: freeText(trimmedOrNull(at(cells, "dive_insurance"))),
      // A `merge` row writes its evidence (that is the point of it); only a
      // `skip` row contributes nothing at all.
      cert: action === "skip" ? null : cert,
      specialties: action === "skip" ? [] : specialties,
      nitrox: action === "skip" ? null : nitrox,
      sizes,
      declinedSizes: action === "skip" ? [] : declinedSizes,
      waiver: action === "skip" ? null : waiver,
      visit: action === "skip" ? null : visit,
      bookingAfterToday: action === "skip" ? null : bookingAfterToday,
      paymentHistory: action === "skip" ? null : paymentHistory,
      notes: action === "skip" ? null : trimmedOrNull(at(cells, "internal_notes")),
      action,
      mergedIntoRow,
      issues,
    };
  });
  const { importable, merged } = partitionImportRows(rows);
  // Evidence counts span both, because a merge row's whole purpose is its cards.
  const written = [...importable, ...merged];
  return {
    mapping,
    unmappedColumns,
    ignoredMedicalColumns,
    rows,
    totals: {
      total: rows.length,
      importable: importable.length,
      merged: merged.length,
      skipped: rows.length - importable.length - merged.length,
      withCard: written.filter((row) => row.cert).length,
      withSpecialty: written.reduce((sum, row) => sum + row.specialties.length, 0),
      withNitrox: written.filter((row) => row.nitrox).length,
      withWaiver: written.filter((row) => row.waiver).length,
      withVisit: written.filter((row) => row.visit).length,
      bookingsAfterToday: written.filter((row) => row.bookingAfterToday).length,
      withPaymentHistory: written.filter((row) => row.paymentHistory).length,
      withNotes: written.filter((row) => Boolean(row.notes)).length,
    },
    fatal: null,
  };
}
