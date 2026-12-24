import type { SizedRentalKind } from "@/lib/gear/rentals";
import { isPlausibleDateOfBirth } from "@/lib/people/age";
import { type Email, toEmailOrNull } from "@/lib/people/email";
import { trimmedOrNull } from "@/lib/platform/text";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { EMAIL_SHAPE, echoedCell, fitSize, freeText } from "./cells";
import type { ImportField } from "./fields";
import type { ImportAssist } from "./mapping";
import { rowCards } from "./row-cards";
import { rowHistory, waiverClaim } from "./row-history";
import type { ImportIssue, PreparedRow, RowCells } from "./types";

/** The row's email, or null with a warning when the cell holds something that is not one. */
function rowEmail(cell: RowCells, issues: ImportIssue[]): Email | null {
  let email = toEmailOrNull(cell("email"));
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
  return email;
}

function rowSizes(cell: RowCells, issues: ImportIssue[]) {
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

function dateOfBirthFrom(cell: RowCells, issues: ImportIssue[]): string | null {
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

/** Whether the row brings in a diver, merges into an earlier row's, or is skipped. */
function placeRow({
  rowNumber,
  fullName,
  email,
  seenEmails,
  issues,
}: {
  rowNumber: number;
  fullName: string;
  email: Email | null;
  seenEmails: Map<string, number>;
  issues: ImportIssue[];
}): Pick<PreparedRow, "action" | "mergedIntoRow"> {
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
  return { action, mergedIntoRow };
}

export type RowContext = {
  rowNumber: number;
  today: CalendarDate;
  assist: ImportAssist | undefined;
  assistedCards: boolean;
  manuallyMapped: boolean;
  nitroxNumberMapped: boolean;
  /** Email to the row number that brought that diver in; this row adds its own. */
  seenEmails: Map<string, number>;
};

/** One body row of the file, read into what the import would write for it. */
export function prepareRow(
  cell: RowCells,
  {
    rowNumber,
    today,
    assist,
    assistedCards,
    manuallyMapped,
    nitroxNumberMapped,
    seenEmails,
  }: RowContext,
): PreparedRow {
  const issues: ImportIssue[] = [];

  const full = trimmedOrNull(cell("full_name"));
  const first = trimmedOrNull(cell("first_name"));
  const last = trimmedOrNull(cell("last_name"));
  const fullName = full ?? [first, last].filter(Boolean).join(" ").trim();

  const email = rowEmail(cell, issues);

  // Row-level provenance: the prior shop/system this record came from, if the
  // file named one. Shared by the card, nitrox card, and waiver record so an
  // imported card is stamped with where the shop verified it before.
  const sourceLabel = trimmedOrNull(cell("waiver_source_name"));

  const { cert, specialties, nitrox } = rowCards(cell, {
    assist,
    assistedCards,
    nitroxNumberMapped,
    sourceLabel,
    issues,
  });

  // Bounded here, at the one door values enter by, rather than at each of the
  // three forms that read them back out (`fitSize`). A declined
  // size raises a `warning` naming its column and quoting the head of the
  // cell: the staffer running the import is the one person who can read it
  // and set the size by hand, and this is the moment they are looking.
  const { sizes, declinedSizes } = rowSizes(cell, issues);

  const waiver = manuallyMapped ? null : waiverClaim(cell, { today, sourceLabel, issues });

  // Date of birth, if the file carries one. Dropped rather than guessed when
  // it isn't a real calendar date or isn't plausible: the column feeds a
  // course minimum-age gate, and a garbage year there is worse than the blank
  // the gate already fails open on.
  const dateOfBirth = dateOfBirthFrom(cell, issues);

  const { visit, bookingAfterToday, paymentHistory } = rowHistory(cell, {
    today,
    sourceLabel,
    issues,
  });

  const { action, mergedIntoRow } = placeRow({ rowNumber, fullName, email, seenEmails, issues });

  return {
    rowNumber,
    fullName,
    email,
    phone: trimmedOrNull(cell("phone")),
    dateOfBirth,
    emergencyContactName: trimmedOrNull(cell("emergency_contact_name")),
    emergencyContactPhone: trimmedOrNull(cell("emergency_contact_phone")),
    diveInsurance: freeText(trimmedOrNull(cell("dive_insurance"))),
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
    notes: action === "skip" ? null : trimmedOrNull(cell("internal_notes")),
    action,
    mergedIntoRow,
    issues,
  };
}
