import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import { LedgerRow } from "@/components/ui/ledger";
import type {
  DiverStatusKind,
  DiverStatusRow,
  DiverStatusTarget,
} from "@/features/people/diver-status";
import { readinessBlockerText } from "@/i18n/readiness-labels";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { formatShortDate, formatTime } from "@/lib/time/format";
import { cardAwaitingAnchor } from "./shared";
import { saysNotCertified, TripNeedsDisclosure, tripNeedsLines } from "./trip-needs";

/**
 * **The status ledger — what is open about this diver, and the one fix each.**
 *
 * The record's one idea, in the same row grammar as the home's stations (ADR
 * 20260827-people-not-lists, decision 1; the language is
 * 20260827-clearwater-surface-language). A kind word in the row's own type
 * with the tone in the ink, one sentence, one act — never a pill, never a
 * tinted panel.
 *
 * **It renders nothing when the diver is clear.** Not a heading, not an
 * "all clear" line, not an empty group: nothing. That silence is the design —
 * the first thing under the masthead is either work or the diver's story, and
 * a green box announcing an absence would spend the reader's first glance
 * saying what a blank space already says. `DiverStatusLedger.test.tsx` pins it,
 * and so does `buildDiverStatus`'s own test on the empty array that gets here.
 *
 * No coral. This is the record's warning-amber half; the record's one earned
 * moment is the line that appears *after* the last row clears
 * (`EarnedMomentLine`, in the masthead slot), which is the only accent ink
 * this page is allowed (decision 11's table).
 */

/** The word a row leads with. A kind is a word in the row's own type, never a chip. */
const KIND_WORD: Record<DiverStatusKind, StaffMessageKey> = {
  certification: "divers.status.kind.certification",
  waiver: "divers.status.kind.waiver",
  payment: "divers.status.kind.payment",
  contact: "divers.status.kind.contact",
  identity: "divers.status.kind.identity",
};

/**
 * A row's words: its sentence, then any more blockers of the same family on
 * that departure (issue #2073), each a sentence of its own.
 */
export function statusRowText(t: StaffTranslator, row: DiverStatusRow): string {
  const first =
    "blocker" in row.sentence
      ? readinessBlockerText(t, row.sentence.blocker)
      : t(row.sentence.key, row.sentence.values);
  const more = (row.alsoBlockers ?? []).map((blocker) => readinessBlockerText(t, blocker));
  return [first, ...more].join(" ");
}

/**
 * Where each fix goes. Three of the four are in-page fragments onto the
 * control that does the work — a fragment link both scrolls to and focuses a
 * focusable target, so "Verify it" lands the cursor on Verify with no
 * JavaScript at all. `collect` is the exception: an order is a page of its own
 * and stays first-class on the Orders ledger.
 */
export const STATUS_TARGET_ANCHORS: Record<
  Exclude<DiverStatusTarget, "collect" | "open_booking" | "open_course_roster">,
  string
> = {
  verify: "#card-awaiting",
  add_card: "#card-add",
  send_waiver: "#waiver-send",
  edit_contact: "#edit-details",
};

function fixHref(row: DiverStatusRow, shopSlug: string, recordPath: string): string {
  const target = row.action?.target;
  if (target === "collect") {
    return row.orderId ? `/shop/${shopSlug}/orders/${row.orderId}` : `${recordPath}#the-story`;
  }
  // The seat itself, on its departure's roster: the Today queue's deep link.
  if (target === "open_booking") {
    return row.tripContext
      ? `/shop/${shopSlug}/trips/${row.tripContext.tripId}#booking-${row.tripContext.bookingId}`
      : "";
  }
  // The ended course session's roster, where the instructor issues the card.
  if (target === "open_course_roster") {
    return row.courseTripId ? `/shop/${shopSlug}/trips/${row.courseTripId}` : "";
  }
  // A row about one kind of card lands on that kind (the original bug: a
  // blocker about the Advanced card landed on an unrelated pending Deep card).
  if (target === "verify" && row.verifies) {
    return `${recordPath}#${cardAwaitingAnchor(row.verifies)}`;
  }
  return target ? `${recordPath}${STATUS_TARGET_ANCHORS[target]}` : "";
}

/**
 * **A fragment on this page is not a route change** — but only while "this
 * page" is the record.
 *
 * Every fix below `collect` is a hash naming a control further down the
 * diver's own record, which is correct there and a dead link anywhere else:
 * the diver sheet over the day (slice 23e) renders these same rows beside a
 * page that has no `#edit-details` on it, and a fix that silently scrolls
 * nowhere is worse than one that is not offered. `recordPath` is empty on the
 * record — the hash stands alone and keeps the native behaviour the note below
 * depends on — and the record's own path everywhere else, which turns the same
 * row into the navigation it has to be.
 */

/**
 * **A fragment on this page is not a route change.**
 *
 * Three of the four fixes land on a control further down the diver's own
 * record, and every file group down there is a closed `<details>` that opens
 * itself when the hash names something inside it
 * (`DiverFileGroupDisclosure`'s `openHashTarget`). That listener hears
 * `hashchange`, which is what a real fragment navigation fires — and what
 * `next/link` does not: it pushes the URL through `history.pushState`, so the
 * hash changed, nothing was told, and "Verify it" scrolled to a door it had
 * left shut. A plain `<a>` also gives the native scroll and focus the anchor
 * comment above promises "with no JavaScript at all".
 *
 * `collect` still goes through `next/link`, because an order really is another
 * page.
 */
function FixLink({
  href,
  className,
  children,
}: {
  href: string;
  className: string;
  children: ReactNode;
}) {
  if (href.startsWith("#")) {
    return (
      <a href={href} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

export function DiverStatusLedger({
  rows,
  t,
  locale,
  timezone,
  shopSlug,
  recordPath = "",
}: {
  rows: DiverStatusRow[];
  t: StaffTranslator;
  locale: string;
  timezone: string;
  /**
   * Where the record lives, when these rows are not on it. Empty on the record
   * itself, so its fixes stay bare fragments; the day's diver sheet passes the
   * record's path so the same fix becomes a navigation to the control.
   */
  recordPath?: string;
  shopSlug: string;
}) {
  if (rows.length === 0) return null;
  return (
    <ul className="mt-8" aria-label={t("divers.status.ariaLabel")}>
      {rows.map((row) => {
        // "Not certified for this trip", with the reasons folded beneath it.
        const notCertified = row.kind === "certification" && saysNotCertified(row);
        const sentence = notCertified ? t("divers.file.notCertified") : statusRowText(t, row);
        return (
          <LedgerRow
            key={`${row.kind}-${row.tone}`}
            kind={{ word: t(KIND_WORD[row.kind]), tone: row.tone }}
            pad="lg"
            // A whole sentence, so on a phone it takes the row's full width
            // under the kind and the fix: beside both it had a ~120px column
            // and ran four to six lines deep.
            stacked
            trailing={
              row.action ? (
                <FixLink
                  href={fixHref(row, shopSlug, recordPath)}
                  // Through `buttonClass` so the 44px target is structural
                  // rather than a remembered `min-h-11` — this is the one tap
                  // the row exists for. `flush`, so its words end on the
                  // column's edge with the file groups' facts below, not 12px
                  // inside it.
                  className={buttonClass({ variant: "link", size: "sm", flush: true })}
                >
                  {t(row.action.labelKey)}
                </FixLink>
              ) : null
            }
          >
            <p className="text-base">{sentence}</p>
            {notCertified ? <TripNeedsDisclosure t={t} lines={tripNeedsLines(t, row)} /> : null}
            {row.tripContext ? (
              <p className="text-sm text-muted">
                {t("divers.status.onDeparture", {
                  when: `${formatShortDate(row.tripContext.startsAt, locale, timezone)} · ${formatTime(
                    row.tripContext.startsAt,
                    locale,
                    timezone,
                  )}`,
                })}
              </p>
            ) : null}
          </LedgerRow>
        );
      })}
    </ul>
  );
}
