import Link from "next/link";
import type { ReactNode } from "react";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { Badge } from "@/components/ui/badge";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { LIST_ROW_SUMMARY_RING } from "@/components/ui/disclosure";
import type { SectionId } from "../settings-groups";

/**
 * The settings directory's row vocabulary — the same "summary first, form on
 * intent" grammar the trip About panel established, pushed to
 * its conclusion: the whole row is the disclosure control, and at rest the row
 * *states its current value* instead of showing the form that would change it.
 *
 * Two shapes, one anatomy (heading left, answer right, caret):
 *
 * - `SettingsRow` — an editable setting: `<summary>` = heading + current value;
 *   opening reveals the description and the form in place.
 * - `SettingsDoorRow` — a destination: the heading is the link and the whole
 *   row is its tap target (stretched overlay), caret pointing onward.
 *
 * **A door row carries no standing caption** (ADR
 * 20260827-clearwater-surface-language, decision 6): a row is its label and,
 * where it has one, its current value; explanation lives where the row opens
 * — or, for a door, on the page it opens. The shell these rows sit in is
 * `InsetGroup` (src/components/ui/ledger.tsx), which is this same grammar
 * written down once for the rest of the app by the same ADR; the bordered
 * `SettingsRowList` that used to live here was a second spelling of it.
 *
 * The `<summary>` carries no focusable descendants — an interactive element
 * nested in a `<summary>` fails axe's nested-interactive rule (see
 * `TripAboutSection`); detail prose that used to hide behind an `InfoHint`
 * button renders as plain text inside the open state instead, where the
 * reader has already asked for more.
 */

/** Where a row's value sits on a phone. */
type SettingsValuePlacement = "stack" | "inline";

function RowSummary({
  heading,
  value,
  valuePlacement = "stack",
  anchorId,
}: {
  heading: string;
  value?: ReactNode;
  valuePlacement?: SettingsValuePlacement;
  /** Fragment target on the heading itself — *inside* the `<details>`, so a
   * hard navigation's reveal algorithm opens the row on its way to it, and so
   * the rail's scroll-spy has one measurable element per section. */
  anchorId?: string;
}) {
  // A heading nested in a `<summary>` (implicit `button` role) is flattened by some screen readers'
  // heading navigation — a known trade, kept because the whole row must be the disclosure control
  // and the visual hierarchy still needs the h3 level (the door rows' h3s remain navigable).
  const desktopCaret = (
    <DisclosureCaret
      direction="down"
      className="hidden text-muted group-open:rotate-180 sm:block"
    />
  );
  const phoneCaret = (
    <DisclosureCaret direction="down" className="text-muted group-open:rotate-180 sm:hidden" />
  );
  const inline = value != null && valuePlacement === "inline";
  const headingElement = (
    <h3
      id={anchorId}
      className={`scroll-mt-24 text-base font-medium ${inline ? "min-w-0" : "sm:shrink-0"}`}
    >
      {heading}
    </h3>
  );
  return (
    <summary
      className={`flex min-h-14 cursor-pointer list-none flex-col justify-center gap-1 px-4 py-3 transition-brand [&::-webkit-details-marker]:hidden hover:bg-surface-sunken sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 ${LIST_ROW_SUMMARY_RING}`}
    >
      {inline ? (
        <span className="flex items-center gap-3 sm:flex-1">
          <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
            {headingElement}
            <span className="shrink-0 whitespace-nowrap text-sm text-muted">{value}</span>
          </span>
          {phoneCaret}
          {desktopCaret}
        </span>
      ) : (
        <span className="flex items-center justify-between gap-4">
          {headingElement}
          {phoneCaret}
        </span>
      )}
      {inline ? null : value != null ? (
        <span className="flex min-w-0 items-center gap-3">
          <span className="text-sm text-muted sm:text-end">{value}</span>
          {desktopCaret}
        </span>
      ) : (
        desktopCaret
      )}
    </summary>
  );
}

export function SettingsRow({
  sectionId,
  activeSection,
  onToggle,
  heading,
  value,
  valuePlacement,
  description,
  detail,
  children,
}: {
  /**
   * Which section of the hub this row is — the id `?saved=<id>` names, the id the rail points at,
   * and the `#anchor` it answers to.
   */
  sectionId?: SectionId;
  /** The section `?saved=` named, if any: that row comes back open. */
  activeSection?: SectionId | null;
  /**
   * Told whether the row is now open, for the rare body that should not do its work until somebody
   * asks for it — `CounterQrCard`'s QR encoder is the one caller, and ~50 KB of it.
   */
  onToggle?: (open: boolean) => void;
  heading: string;
  /** The current answer, stated at rest. Pass a `Badge` only for an exceptional state. */
  value?: ReactNode;
  /** `inline` for a `Badge` value, which sits on the heading's line on a phone too. */
  valuePlacement?: SettingsValuePlacement;
  /** What this setting is for — shown once the row is open. */
  description?: string;
  /** The longer once-interesting explanation, below the description when open. */
  detail?: string;
  children: ReactNode;
}) {
  // **A row opens for one reason: the reader asked, or the save they just made landed here.**
  // "Online payments" used to force itself open whenever the shop had no Stripe account — so the
  // one row on a directory of twenty-seven arrived expanded, showing a warning box its own summary
  // already states as "Not connected".
  const open = Boolean(sectionId != null && activeSection === sectionId);
  const body = (
    <>
      <RowSummary
        heading={heading}
        value={value}
        valuePlacement={valuePlacement}
        anchorId={sectionId}
      />
      <div className="px-4 pb-6 sm:px-5">
        {description ? <p className="text-sm text-muted">{description}</p> : null}
        {detail ? (
          <p className={description ? "mt-1 text-sm text-muted" : "text-sm text-muted"}>{detail}</p>
        ) : null}
        {children}
      </div>
    </>
  );
  if (sectionId) {
    return (
      <div data-settings-section={sectionId}>
        <AutoOpenDetails
          openOnHash={sectionId}
          open={open}
          onToggle={onToggle}
          className="group scroll-mt-24"
        >
          {body}
        </AutoOpenDetails>
      </div>
    );
  }
  return (
    <details
      open={open}
      onToggle={onToggle ? (event) => onToggle(event.currentTarget.open) : undefined}
      className="group"
    >
      {body}
    </details>
  );
}

export function SettingsDoorRow({
  href,
  heading,
  external,
  note,
  state,
}: {
  href: string;
  heading: string;
  /** The connection's state word, a pill beside the caret. */
  state?: { text: string; tone: "neutral" | "warning" };
  /** A `mailto:`/`https:` destination rather than an app route. */
  external?: boolean;
  /** An errand behind the door, in a line under the heading (the fleet's missing radio identity). */
  note?: string;
}) {
  // **Focus is ringed on the stretched overlay, the row a pointer has**, drawn inset like a
  // setting's summary (`LIST_ROW_SUMMARY_RING`) and bent into the group's corners at either end, so
  // a keyboard reader sees one ring shape down the whole hub.
  const linkClass =
    "font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:focus-ring-inset group-first/door:after:rounded-t-panel group-last/door:after:rounded-b-panel";
  // The outer box is what the group's `divide-y` hangs its rule on, and the row's height lives on
  // the box inside it — the shape a setting has, whose `<details>` takes the rule and whose
  // `<summary>` is 56px.
  return (
    <div className="group/door" data-settings-door>
      <div className="relative flex min-h-14 items-center justify-between gap-4 px-4 py-3 transition-brand hover:bg-surface-sunken sm:px-5">
        <div className="min-w-0">
          <h3 className="text-base">
            {external ? (
              <a href={href} className={linkClass}>
                {heading}
              </a>
            ) : (
              <Link href={href} className={linkClass}>
                {heading}
              </Link>
            )}
          </h3>
          {note ? <p className="text-sm text-warning-strong">{note}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {state ? <Badge tone={state.tone}>{state.text}</Badge> : null}
          <DisclosureCaret direction="right" className="text-muted" />
        </div>
      </div>
    </div>
  );
}
