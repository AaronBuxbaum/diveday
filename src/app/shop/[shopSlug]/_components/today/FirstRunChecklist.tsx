import Link from "next/link";
import { Copyable } from "@/components/Copyable";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { DoorChevron, LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import { SettledCheck } from "@/components/ui/SettledCheck";
import { settingsFragmentHref } from "@/lib/platform/settings-fragments";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * A new, real shop's Today is otherwise an empty work queue. Each completion state comes from a
 * real query, never a dismiss-and-forget flag. **Day zero is a state of the home, never a wizard**
 * (ADR 20260827-first-light, decision 6, in the grammar ADR 20260827-clearwater-surface-language
 * gives every other surface).
 */

export type FirstRunChecklistCopy = {
  // copy-type-ok: there when the rule was set
  groupLabel: string;
  // copy-type-ok: there when the rule was set
  subtitle: string;
  // copy-type-ok: there when the rule was set
  progress: string;
  // copy-type-ok: there when the rule was set
  contactTitle: string;
  // copy-type-ok: there when the rule was set
  contactBody: string;
  // copy-type-ok: there when the rule was set
  contactAction: string;
  // copy-type-ok: there when the rule was set
  contactDone: string;
  // copy-type-ok: there when the rule was set
  profileTitle: string;
  // copy-type-ok: there when the rule was set
  profileBody: string;
  // copy-type-ok: there when the rule was set
  profileAction: string;
  // copy-type-ok: there when the rule was set
  profileDone: string;
  // copy-type-ok: there when the rule was set
  unitsTitle: string;
  // copy-type-ok: there when the rule was set
  unitsBody: string;
  // copy-type-ok: there when the rule was set
  unitsAction: string;
  // copy-type-ok: there when the rule was set
  unitsDone: string;
  // copy-type-ok: there when the rule was set
  siteTitle: string;
  // copy-type-ok: there when the rule was set
  siteBody: string;
  // copy-type-ok: there when the rule was set
  siteAction: string;
  // copy-type-ok: there when the rule was set
  siteDone: string;
  // copy-type-ok: there when the rule was set
  releaseTitle: string;
  // copy-type-ok: there when the rule was set
  releaseBody: string;
  // copy-type-ok: there when the rule was set
  releaseAction: string;
  // copy-type-ok: there when the rule was set
  releaseDone: string;
  // copy-type-ok: there when the rule was set
  emergencyTitle: string;
  // copy-type-ok: there when the rule was set
  emergencyBody: string;
  // copy-type-ok: there when the rule was set
  emergencyAction: string;
  // copy-type-ok: there when the rule was set
  emergencyDone: string;
  // copy-type-ok: there when the rule was set
  tripTitle: string;
  // copy-type-ok: there when the rule was set
  tripBody: string;
  // copy-type-ok: there when the rule was set
  tripAction: string;
  // copy-type-ok: there when the rule was set
  tripDone: string;
  /** The private departure sign-up made: its own title, body and door. */
  // copy-type-ok: there when the rule was set
  tripPrivateTitle: string;
  // copy-type-ok: there when the rule was set
  tripPrivateBody: string;
  // copy-type-ok: there when the rule was set
  tripPrivateAction: string;
  // copy-type-ok: there when the rule was set
  diversTitle: string;
  // copy-type-ok: there when the rule was set
  diversBody: string;
  // copy-type-ok: there when the rule was set
  diversAction: string;
  // copy-type-ok: there when the rule was set
  diversDone: string;
  // copy-type-ok: there when the rule was set
  teamTitle: string;
  // copy-type-ok: there when the rule was set
  teamBody: string;
  // copy-type-ok: there when the rule was set
  teamAction: string;
  // copy-type-ok: there when the rule was set
  teamDone: string;
  // copy-type-ok: there when the rule was set
  hide: string;
  // copy-type-ok: there when the rule was set
  scheduleTitle: string;
  // copy-type-ok: there when the rule was set
  scheduleBody: string;
  // copy-type-ok: there when the rule was set
  scheduleCopy: string;
  // copy-type-ok: there when the rule was set
  scheduleCopied: string;
  // copy-type-ok: there when the rule was set
  scheduleCopyFailed: string;
  // copy-type-ok: there when the rule was set
  stripeTitle: string;
  // copy-type-ok: there when the rule was set
  stripeBody: string;
  // copy-type-ok: there when the rule was set
  stripeAction: string;
  // copy-type-ok: there when the rule was set
  stripeDone: string;
  // copy-type-ok: there when the rule was set
  doneBadge: string;
};

/**
 * The fix on the **one** step that cannot be the row itself: Stripe's, whose anchor has to do a
 * full navigation (see its row below). Every other open step ends in nothing at all — the row is
 * the door, and `LedgerRow` draws that chevron itself.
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
  // One object, not two props: `LedgerRow`'s door is a union, so a row can never reach a reader as
  // a link with no accessible name.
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
        ) : // **Nothing: the row is the door**.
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

// length-ok: over the limit when the rule was set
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
          // Straight to the open contact row — the settings hub keeps its forms behind summary
          // rows, and a link that promises a form must land on it open.
          href={settingsFragmentHref(shopSlug, "contact")}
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
        <ChecklistStep
          title={copy.unitsTitle}
          body={copy.unitsBody}
          done={unitsDone}
          doneLabel={copy.unitsDone}
          doneBadge={copy.doneBadge}
          href={settingsFragmentHref(shopSlug, "units")}
          actionLabel={copy.unitsAction}
          primary={nextStep === "units"}
        />
        <ChecklistStep
          title={copy.siteTitle}
          body={copy.siteBody}
          done={siteDone}
          doneLabel={copy.siteDone}
          doneBadge={copy.doneBadge}
          // The **library**, not its blank form (slice 10d). A shop with no sites is offered two
          // doors there — write one, or take one of the 34 published Florida templates — and a link
          // that lands straight on an empty form has quietly made that choice for them (ADR
          // 20260827-the-shops-shelves).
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
          <div className="min-w-0">
            <p className="font-medium">{copy.scheduleTitle}</p>
            <p className="mt-0.5 text-sm text-muted">{copy.scheduleBody}</p>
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
