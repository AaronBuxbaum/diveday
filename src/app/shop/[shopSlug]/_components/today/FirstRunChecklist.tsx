import Link from "next/link";
import { Copyable } from "@/components/Copyable";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { DoorChevron, LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import { SettledCheck } from "@/components/ui/SettledCheck";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * A new, real shop's Today is otherwise an empty work queue. This replaces
 * that blank landing with six persisted setup checks plus two guided actions
 * (schedule a trip and share its public link). Each completion state comes
 * from a real query, never a dismiss-and-forget flag.
 *
 * **Day zero is a state of the home, never a wizard** (ADR
 * 20260827-first-light, decision 6, in the grammar ADR
 * 20260827-clearwater-surface-language gives every other surface). The
 * primary-tinted card of nested step boxes is one **First morning** ledger
 * group, and the group is the day spine's *leading* group rather than a panel
 * standing in its place: `DaySpine` renders it above the stations, so day zero
 * reads as one more state of the same column of work every other morning is.
 *
 * Three shapes, and an open step is exactly one of them:
 *
 * - **Settled** — a done step is a line carrying {@link SettledCheck}'s drawn
 *   mark and the fact it settled on, with nothing left to press.
 * - **The one primary** — exactly one open step carries the page's one
 *   primary-weight button: the next thing to do.
 * - **A door** — every other open step *is* the link, the destination named on
 *   the stretched overlay and a quiet chevron for everyone else (principle 10,
 *   "actions ride on their objects"). Seven rows each offering a button is
 *   seven next actions, which is none.
 *
 * Everything the shipped checklist already owned is unchanged underneath: the
 * persisted facts, the demo exclusion, `FIRST_RUN_STEP_COUNT`, `Copyable` on the schedule-link row, the
 * Stripe row's plain `<a>` (its route 302s to Stripe's OAuth authorize URL,
 * which Next's client navigation cannot follow, so that one step is a link
 * beside the row rather than the row itself), and the `data-first-run-primary`
 * hook the onboarding e2e reads to prove there is exactly one.
 *
 * The group stands until every step is done or the owner hides it
 * (desk-ops-01, #5068), whether or not a departure exists: a shop that typed a
 * boat at sign-up still has everything else to do. Once gone it never comes
 * back. One step outlives it: `ReleaseStillSample`.
 */

export type FirstRunChecklistCopy = {
  groupLabel: string;
  subtitle: string;
  progress: string;
  contactTitle: string;
  contactBody: string;
  contactAction: string;
  contactDone: string;
  profileTitle: string;
  profileBody: string;
  profileAction: string;
  profileDone: string;
  unitsTitle: string;
  unitsBody: string;
  unitsAction: string;
  unitsDone: string;
  siteTitle: string;
  siteBody: string;
  siteAction: string;
  siteDone: string;
  releaseTitle: string;
  releaseBody: string;
  releaseAction: string;
  releaseDone: string;
  emergencyTitle: string;
  emergencyBody: string;
  emergencyAction: string;
  emergencyDone: string;
  tripTitle: string;
  tripBody: string;
  tripAction: string;
  tripDone: string;
  /** The private departure sign-up made: its own title, body and door. */
  tripPrivateTitle: string;
  tripPrivateBody: string;
  tripPrivateAction: string;
  diversTitle: string;
  diversBody: string;
  diversAction: string;
  diversDone: string;
  teamTitle: string;
  teamBody: string;
  teamAction: string;
  teamDone: string;
  hide: string;
  scheduleTitle: string;
  scheduleBody: string;
  scheduleCopy: string;
  scheduleCopied: string;
  scheduleCopyFailed: string;
  stripeTitle: string;
  stripeBody: string;
  stripeAction: string;
  stripeDone: string;
  doneBadge: string;
};

/**
 * The fix on the **one** step that cannot be the row itself: Stripe's, whose
 * anchor has to do a full navigation (see its row below). The destination's
 * name and a chevron, in the row's own type.
 *
 * Every other open step ends in nothing at all — the row is the door, and
 * `LedgerRow` draws that chevron itself (ADR 20260911-clear-the-deck). This
 * one draws the same glyph in the same box (`DoorChevron`), so its arrow ends
 * on the content edge the doors' arrows end on; the square `chevron-right` it
 * drew stopped 5px short of it (pixel-craft class 2).
 *
 * **And as far from its words as a door's arrow is from its row's** (`gap-3`,
 * the row's own gap). The cropped glyph has no side bearing left to stand in
 * for a gap: at `gap-1` "payments" and its arrow sat 4px apart where every
 * door's arrow stands 11-12px clear of its words (K-118 review, today-empty).
 */
function StepDoorLabel({ label }: { label: string }) {
  return (
    <span className="flex shrink-0 items-center gap-3 text-sm font-medium text-primary">
      {label}
      <DoorChevron ink="current" />
    </span>
  );
}

function ChecklistStep({
  title,
  body,
  done,
  doneLabel,
  doneBadge,
  href,
  actionLabel,
  primary,
}: {
  title: string;
  body: string;
  done: boolean;
  doneLabel: string;
  doneBadge: string;
  href: string;
  actionLabel: string;
  /** This is the one open step carrying the page's primary. */
  primary: boolean;
}) {
  // One object, not two props: `LedgerRow`'s door is a union, so a row can
  // never reach a reader as a link with no accessible name. A step holding the
  // primary is deliberately *not* a door — the button beside it is the tap,
  // and a stretched overlay under it would be a second one.
  const door = done || primary ? {} : { href, linkLabel: actionLabel };
  return (
    <LedgerRow
      // A settled step says so in words as well as in the mark — `SettledCheck`
      // has no way to be used as a bare tick — and it stands where that step's
      // button used to be, so a finished row offers nothing to press.
      trailing={
        done ? (
          <SettledCheck settled label={doneBadge} />
        ) : primary ? (
          <Link
            href={href}
            data-first-run-primary="true"
            className={buttonClass({ size: "sm", variant: "primary" })}
          >
            {actionLabel}
          </Link>
        ) : // **Nothing: the row is the door** (ADR 20260911-clear-the-deck,
        // the floor's first row). This step used to end in its own verb and
        // its own chevron, beside the chevron `LedgerRow` draws for any row
        // carrying an `href` — the same verb the stretched overlay below
        // already names for a screen reader. The one filled control above is
        // the group's one primary; the rest are rows you press.
        null
      }
      {...door}
    >
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-sm text-muted">{done ? doneLabel : body}</p>
      </div>
    </LedgerRow>
  );
}

/** The path of the public schedule's address, for display: `/s/blue-mantis`. */
export function schedulePathOf(url: string): string {
  if (url.startsWith("/")) return url;
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function FirstRunChecklist({
  shopSlug,
  scheduleUrl,
  contactDone,
  profileDone,
  diveSiteCount,
  unitsDone,
  releaseDone,
  emergencyDone,
  tripDone = false,
  privateTrip = null,
  diversDone = false,
  teamDone = false,
  switchingFrom = null,
  stripeDone,
  hideAction,
  copy,
}: {
  shopSlug: string;
  scheduleUrl: string;
  contactDone: boolean;
  profileDone: boolean;
  diveSiteCount: number;
  /** The shop has saved its units at least once — see the step below. */
  unitsDone: boolean;
  /** The live release is no longer DiveDay's sample text (`isSampleRelease`). */
  releaseDone: boolean;
  /** The emergency card carries a number to dial (`emergencyCardHasNumbers`). */
  emergencyDone: boolean;
  /** A public departure exists. */
  tripDone?: boolean;
  /** The private departure sign-up made, while nothing is on sale. */
  privateTrip?: { id: string; title: string } | null;
  /** Any diver is on file. */
  diversDone?: boolean;
  /** Anyone besides the owner has been invited. */
  teamDone?: boolean;
  /** The switching guide the set-up request named: the import opens on it. */
  switchingFrom?: string | null;
  stripeDone: boolean;
  /** Hides the group for the whole shop; absent for a reader who may not. */
  hideAction?: () => Promise<void>;
  copy: FirstRunChecklistCopy;
}) {
  const siteDone = diveSiteCount > 0;
  // The one primary walks the steps in the order they are listed; Stripe's row
  // is a plain link of its own and never carries it.
  const order = [
    ["contact", contactDone],
    ["profile", profileDone],
    ["units", unitsDone],
    ["site", siteDone],
    ["release", releaseDone],
    ["emergency", emergencyDone],
    ["trip", tripDone],
    ["divers", diversDone],
    ["team", teamDone],
  ] as const;
  const nextStep = order.find(([, done]) => !done)?.[0] ?? null;
  // The departure sign-up made is private until the shop prices it, so the step
  // opens that departure's edit rather than a blank one beside it.
  const tripStep = privateTrip
    ? {
        title: copy.tripPrivateTitle,
        body: copy.tripPrivateBody,
        href: `${shopPath(shopSlug, "trips", privateTrip.id)}?view=edit`,
        action: copy.tripPrivateAction,
      }
    : {
        title: copy.tripTitle,
        body: copy.tripBody,
        href: `/shop/${shopSlug}/schedule/board?add=1`,
        action: copy.tripAction,
      };
  const importHref = `${shopPath(shopSlug, "settings", "import")}${
    switchingFrom ? `?from=${encodeURIComponent(switchingFrom)}` : ""
  }`;

  return (
    <LedgerGroup as="h2" id="first-run-heading" label={copy.groupLabel} meta={copy.progress}>
      <p className="text-sm text-muted">{copy.subtitle}</p>
      <ol className="mt-3">
        <ChecklistStep
          title={copy.contactTitle}
          body={copy.contactBody}
          done={contactDone}
          doneLabel={copy.contactDone}
          doneBadge={copy.doneBadge}
          // Straight to the open contact row — the settings hub keeps its forms
          // behind summary rows, and a link that promises a form must land on
          // it open.
          href={`/shop/${shopSlug}/settings#contact`}
          actionLabel={copy.contactAction}
          primary={nextStep === "contact"}
        />
        <ChecklistStep
          title={copy.profileTitle}
          body={copy.profileBody}
          done={profileDone}
          doneLabel={copy.profileDone}
          doneBadge={copy.doneBadge}
          href={`/shop/${shopSlug}/settings/profile`}
          actionLabel={copy.profileAction}
          primary={nextStep === "profile"}
        />
        {/* **The two settings the shop never chose.** Onboarding derives both
            from the timezone it picked (`src/lib/shop-setup/curated-defaults.ts`), and
            both are expensive to get wrong: `price_cents` counts the *current*
            currency's minor unit, and a depth typed under the wrong unit was
            converted on the way in. So the shop is asked to look, once, before
            it has priced anything (issue #712). */}
        <ChecklistStep
          title={copy.unitsTitle}
          body={copy.unitsBody}
          done={unitsDone}
          doneLabel={copy.unitsDone}
          doneBadge={copy.doneBadge}
          href={`/shop/${shopSlug}/settings#units`}
          actionLabel={copy.unitsAction}
          primary={nextStep === "units"}
        />
        <ChecklistStep
          title={copy.siteTitle}
          body={copy.siteBody}
          done={siteDone}
          doneLabel={copy.siteDone}
          doneBadge={copy.doneBadge}
          // The **library**, not its blank form (slice 10d). A shop with no
          // sites is offered two doors there — write one, or take one of the
          // 34 published Florida templates — and a link that lands straight on
          // an empty form has quietly made that choice for them
          // (ADR 20260827-the-shops-shelves).
          href={`/shop/${shopSlug}/dive-sites`}
          actionLabel={copy.siteAction}
          primary={nextStep === "site"}
        />
        {/* **The one legal document, read before anyone can sign it.** Sign-up
            publishes DiveDay's sample release as version 1, so the first
            departure saved below lists a trip whose divers sign words nobody at
            the shop has read. Placed before the departure for that reason, and
            done only when the live text is the shop's own (third UX review,
            item 30). The door lands on the editor open (`#release`). */}
        <ChecklistStep
          title={copy.releaseTitle}
          body={copy.releaseBody}
          done={releaseDone}
          doneLabel={copy.releaseDone}
          doneBadge={copy.doneBadge}
          href={`${shopPath(shopSlug, "settings", "waivers")}#release`}
          actionLabel={copy.releaseAction}
          primary={nextStep === "release"}
        />
        {/* **The numbers the crew dials at sea** (fifth loop, item 3). They ride
            on every manifest, offline too, and DiveDay fills in none of them;
            asked before the first departure so no boat sails with a blank
            card. */}
        <ChecklistStep
          title={copy.emergencyTitle}
          body={copy.emergencyBody}
          done={emergencyDone}
          doneLabel={copy.emergencyDone}
          doneBadge={copy.doneBadge}
          href={shopPath(shopSlug, "settings", "emergency-reference")}
          actionLabel={copy.emergencyAction}
          primary={nextStep === "emergency"}
        />
        <ChecklistStep
          title={tripStep.title}
          body={tripStep.body}
          done={tripDone}
          doneLabel={copy.tripDone}
          doneBadge={copy.doneBadge}
          href={tripStep.href}
          actionLabel={tripStep.action}
          primary={nextStep === "trip"}
        />
        <LedgerRow
          trailing={
            <Copyable
              layout="inline"
              flush
              value={scheduleUrl}
              copyLabel={copy.scheduleCopy}
              copiedLabel={copy.scheduleCopied}
              failedLabel={copy.scheduleCopyFailed}
            />
          }
        >
          {/* `min-w-0`, or the `truncate` below never fires: a flex item
              defaults to `min-width:auto`, so the row grows to its widest child
              — the URL — and pushes the page wider than the viewport instead of
              clipping it. */}
          <div className="min-w-0">
            <p className="font-medium">{copy.scheduleTitle}</p>
            <p className="mt-0.5 text-sm text-muted">{copy.scheduleBody}</p>
            {/* The address as a short door, not a URL in prose (UX review
                2026-10-10, item 29): the path names the page, the copy control
                beside it carries the whole address. The 44px floor overhangs
                the line (`-my-3`), so the target costs the row no height; the
                inner span truncates, since a flex box cannot (#2405). */}
            <a
              href={scheduleUrl}
              target="_blank"
              rel="noreferrer"
              className="-my-3 flex min-h-11 max-w-full items-center pt-1 font-mono text-xs text-muted underline-offset-2 hover:underline"
            >
              <span className="truncate">{schedulePathOf(scheduleUrl)}</span>
            </a>
          </div>
        </LedgerRow>
        {/* **Bring the divers over** (desk-ops-03): a switching shop arrives with
            thousands of customers. The import opens on the system its set-up
            request named, which names its switching guide. */}
        <ChecklistStep
          title={copy.diversTitle}
          body={copy.diversBody}
          done={diversDone}
          doneLabel={copy.diversDone}
          doneBadge={copy.doneBadge}
          href={importHref}
          actionLabel={copy.diversAction}
          primary={nextStep === "divers"}
        />
        <ChecklistStep
          title={copy.teamTitle}
          body={copy.teamBody}
          done={teamDone}
          doneLabel={copy.teamDone}
          doneBadge={copy.doneBadge}
          href={shopPath(shopSlug, "settings", "team")}
          actionLabel={copy.teamAction}
          primary={nextStep === "team"}
        />
        {/* **The one step that is not the row.** Every other open step is a
            door — the row itself, stretched over a `<Link>`. This one cannot
            be: its route 302s to Stripe's OAuth authorize URL, and Next's
            client-side navigation would follow that redirect via fetch, a
            cross-origin request Stripe's CORS policy rejects. So the fix sits
            beside the row as a plain `<a>` doing a full navigation, wearing
            the same words and chevron the doors wear — and the 44px floor
            the overlay gives them (K-451): the row centres its trailing slot
            and overhangs its inset, so the target costs the row no height. */}
        <LedgerRow
          trailing={
            stripeDone ? (
              <SettledCheck settled label={copy.doneBadge} />
            ) : (
              <a
                href={`/shop/${shopSlug}/settings/connect`}
                className={`${tapTargetLinkClass} hover:underline`}
              >
                <StepDoorLabel label={copy.stripeAction} />
              </a>
            )
          }
        >
          <div className="min-w-0">
            <p className="font-medium">{copy.stripeTitle}</p>
            <p className="mt-0.5 text-sm text-muted">
              {stripeDone ? copy.stripeDone : copy.stripeBody}
            </p>
          </div>
        </LedgerRow>
      </ol>
      {hideAction ? (
        <form action={hideAction} className="mt-2 flex justify-end">
          <SubmitButton
            pendingLabel={copy.hide}
            className={buttonClass({ size: "sm", variant: "ghost" })}
          >
            {copy.hide}
          </SubmitButton>
        </form>
      ) : null}
    </LedgerGroup>
  );
}
