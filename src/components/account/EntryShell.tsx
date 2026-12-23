import type { ComponentProps, ReactNode } from "react";
import { EYEBROW_CLASS } from "@/components/EyebrowBackLink";
import { Wordmark } from "@/components/Logo";
import { SkeletonLineBars, type SkeletonLines } from "@/components/ShopPageHeader";
import { byPlace } from "@/components/ui/by-place";
import { Bone, Pending } from "@/components/ui/pending";
import { SHELL_TITLE_CLASS } from "@/components/ui/typography";

/**
 * The one door into DiveDay: identity (`wordmark` or `eyebrow`), the question,
 * the action (a panel from `sm` up, none on a phone; `panel={false}` for a
 * one-button door), and the way out (`footer`). One primary per door (ADR
 * 20260827-first-light), held by `EntryShell.test.tsx` over the door pages.
 * Words arrive as props, so it serves every locale context.
 */
function ResolvedEntryShell({
  wordmark = false,
  homeLink = false,
  eyebrow,
  title,
  description,
  width = "sm",
  panel = true,
  footer,
  children,
}: {
  /** Show the DiveDay mark above the title — for pages with no nav above. */
  wordmark?: boolean;
  homeLink?: boolean;
  /** Small uppercase line above the title (a shop's name, "Founding shop"). */
  eyebrow?: string;
  title: string;
  /** A sentence, or a short list of them (`/get-set-up`'s what-happens-next). */
  description?: ReactNode;
  /** `sm` for the two-field doors, `lg` for onboarding's two-section form. */
  width?: "sm" | "lg";
  /** `false` when the whole action is one button — no box around a control. */
  panel?: boolean;
  /** Quiet centered links below the panel — the way out, never inside. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className={entryMainClass(width)}>
      <header className="text-center">
        {wordmark ? (
          <Wordmark href={homeLink ? "/" : undefined} className="mb-8 justify-center" />
        ) : null}
        {eyebrow ? <p className={`${EYEBROW_CLASS} mb-2`}>{eyebrow}</p> : null}
        <h1 className={`${SHELL_TITLE_CLASS} text-balance`}>{title}</h1>
        {typeof description === "string" ? (
          <p className="mx-auto mt-2 max-w-prose text-balance text-muted">{description}</p>
        ) : description ? (
          <div className="mx-auto mt-2 max-w-prose text-balance text-muted">{description}</div>
        ) : null}
      </header>
      {panel ? (
        <div className={entryPanelClass}>{children}</div>
      ) : (
        <div className="mt-8 flex flex-col items-center gap-4 text-center">{children}</div>
      )}
      {footer ? (
        <footer
          className={`mt-8 flex flex-col items-center gap-2 text-center text-sm text-muted ${FOOTER_LINK_SLOT}`}
        >
          {footer}
        </footer>
      ) : null}
    </main>
  );
}

/**
 * A link a door hands on is a 44px tap target, spelled out because Tailwind
 * reads classes whole; `EntryShell.test.tsx` holds it in step with
 * `tapTargetLinkClass`. `:where(&)` makes it a floor a link's own class
 * outranks; `-my-3` grows the target without growing the line. The footer
 * reaches every link (`_a`); a terminal door only a link that is the whole action (`>a`).
 */
const FOOTER_LINK_SLOT =
  "[:where(&)_a]:inline-flex [:where(&)_a]:min-h-11 [:where(&)_a]:min-w-11 [:where(&)_a]:items-center [:where(&)_a]:justify-center [:where(&)_a]:-my-3";
const ACTION_LINK_SLOT =
  "[:where(&)>a]:inline-flex [:where(&)>a]:min-h-11 [:where(&)>a]:items-center [:where(&)>a]:-my-3";

/** The centered column every door shares; exported so the pending face wears the same frame. */
export function entryMainClass(width: "sm" | "lg") {
  return `mx-auto flex w-full ${width === "lg" ? "max-w-xl" : "max-w-md"} flex-1 flex-col justify-center px-6 py-12 sm:py-16`;
}

/** The form panel: nothing on a phone, a bordered surface from `sm` up. */
const entryPanelClass =
  "mt-8 sm:rounded-panel sm:border sm:border-border sm:bg-surface sm:p-8 sm:shadow-bed";

/**
 * The closed set of marks a terminal door may wear (ADR 20260827-first-light):
 * a caller names the situation, never the picture. `cancelled` is a fifth: a
 * booking cancelled underneath a diver has a link that works.
 */
export const DOOR_GLYPH_IDS = ["sent", "expired", "done", "quiet", "cancelled"] as const;

export type DoorGlyphId = (typeof DOOR_GLYPH_IDS)[number];

/** Path data keyed by id, so the compiler refuses an id with no drawing; drawn in `currentColor`. */
const DOOR_GLYPH_MARKS: Record<DoorGlyphId, readonly string[]> = {
  // An envelope, flap open toward the reader.
  sent: [
    "M5.5 5.5h13a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5h-13a2.5 2.5 0 0 1-2.5-2.5v-8a2.5 2.5 0 0 1 2.5-2.5Z",
    "M3.9 7.2 12 13l8.1-5.8",
  ],
  // A clock, hands just past the hour.
  expired: ["M12 3.75a8.25 8.25 0 1 1 0 16.5 8.25 8.25 0 1 1 0-16.5Z", "M12 7.25V12l3.25 2"],
  // A check, drawn in one stroke.
  done: ["m5.25 12.5 4.5 4.5 9-9.5"],
  // A bell at rest: no motion lines, because nothing is ringing any more.
  quiet: [
    "M6.75 17h10.5c-1.1-1.35-1.6-2.9-1.6-4.9V11a3.65 3.65 0 0 0-7.3 0v1.1c0 2-.5 3.55-1.6 4.9Z",
    "M10.35 19.4a2 2 0 0 0 3.3 0",
  ],
  // A calendar sheet: the day is off, not the link.
  cancelled: [
    "M6 5.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5V8A2.5 2.5 0 0 1 6 5.5Z",
    "M3.5 10h17M8 3.75v3.5M16 3.75v3.5",
  ],
};

/**
 * A terminal outcome as the whole page (docs/design/principles.md #4): a drawn
 * mark, a heading, subtext, at most one way onward, no card border.
 */
export function EntryDone({
  wordmark = false,
  homeLink = false,
  glyph,
  title,
  text,
  action,
}: {
  /** The DiveDay mark, for a dead link that resolves no shop; never beside a shop's name. */
  wordmark?: boolean;
  homeLink?: boolean;
  /** Which situation this is — the component owns the drawing. */
  glyph: DoorGlyphId;
  title: string;
  text: string;
  /** One quiet way onward (usually a link back to sign-in), or nothing. */
  action?: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center px-6 py-12 text-center sm:py-16">
      {wordmark ? (
        <Wordmark href={homeLink ? "/" : undefined} className="mb-8 justify-center" />
      ) : null}
      <div
        aria-hidden="true"
        className="grid size-14 place-items-center rounded-full bg-surface-sunken"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="size-7"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {DOOR_GLYPH_MARKS[glyph].map((mark) => (
            <path key={mark} d={mark} />
          ))}
        </svg>
      </div>
      <h1 className={`mt-6 ${SHELL_TITLE_CLASS} text-balance`}>{title}</h1>
      <p className="mt-3 max-w-prose text-balance text-muted">{text}</p>
      {action ? <div className={`mt-6 text-sm ${ACTION_LINK_SLOT}`}>{action}</div> : null}
    </main>
  );
}

/**
 * Body-shaped skeleton on the shell's own class constants; `fields` is one slot
 * per label+control pair, and line counts are `SkeletonLines`.
 */
function PendingEntryShell({
  wordmark = false,
  eyebrow = false,
  titleLines = 1,
  description = true,
  descriptionLines = 1,
  width = "sm",
  panel = true,
  fields = [],
  body,
  trailingLink = false,
  footnote = true,
}: {
  wordmark?: boolean;
  /** Stands in for the small uppercase line above the title. */
  eyebrow?: boolean;
  /** How many lines the title wraps to. */
  titleLines?: SkeletonLines;
  /** `false` for a door whose shell has no `description` (sign-in, verify, onboarding). */
  description?: boolean;
  /** How many lines the description wraps to. */
  descriptionLines?: SkeletonLines;
  width?: "sm" | "lg";
  panel?: boolean;
  fields?: readonly string[];
  /** Lines of a panel that holds a sentence and one button rather than a form. */
  body?: SkeletonLines;
  /** A text link after the last field — sign-in's "Forgot password?". */
  trailingLink?: boolean;
  /** `true` for one one-line sentence, or the lines each footer sentence wraps to. */
  footnote?: boolean | readonly SkeletonLines[];
}) {
  return (
    <main className={entryMainClass(width)}>
      <Pending>
        {/* The shell's `<header>`, bar for line, at the shell's own line boxes. */}
        <div>
          {wordmark ? <Bone className="mx-auto mb-8 h-6 w-28" /> : null}
          {eyebrow ? <Bone className="mx-auto mb-2 h-4 w-24" /> : null}
          <SkeletonLineBars lines={titleLines} height="h-9" width="mx-auto w-56 max-w-full" />
          {description ? (
            <div className="mt-2">
              <SkeletonLineBars
                lines={descriptionLines}
                height="h-6"
                width="mx-auto w-72 max-w-full"
              />
            </div>
          ) : null}
        </div>
        {/* The form's own rhythm: `gap-4` fields over a 48px `md` submit. */}
        {panel ? (
          <div className={entryPanelClass}>
            {fields.map((slot, index) => (
              <div key={slot} className={index === 0 ? "" : "mt-4"}>
                <Bone className="h-4 w-28" />
                <Bone shape="control" className="mt-2 h-12 w-full" />
              </div>
            ))}
            {body !== undefined ? (
              <SkeletonLineBars lines={body} height="h-6" width="w-full max-w-sm" />
            ) : null}
            {trailingLink ? (
              <div className="mt-4 flex h-8 items-center justify-end">
                <Bone className="h-4 w-32" />
              </div>
            ) : null}
            <Bone
              shape="control"
              className={`${body !== undefined ? "mt-6" : "mt-4"} h-12 w-full`}
            />
          </div>
        ) : (
          <Bone shape="control" className="mx-auto mt-8 h-12 w-44" />
        )}
        {/* The footer's 20px rows at the shell's `mt-8` and `gap-2`. */}
        {footnote === true ? (
          <div className="mt-8 flex h-5 items-center justify-center">
            <Bone className="h-4 w-44" />
          </div>
        ) : footnote ? (
          <div className="mt-8 flex flex-col gap-2">
            {byPlace(footnote, (lines) => (
              <div>
                <SkeletonLineBars lines={lines} height="h-5" width="mx-auto w-72 max-w-full" />
              </div>
            ))}
          </div>
        ) : null}
      </Pending>
    </main>
  );
}

/** The door, or with `pending` the same door drawn as bars for a route's `loading.tsx`. */
export function EntryShell(
  props:
    | ({ pending?: false } & ComponentProps<typeof ResolvedEntryShell>)
    | ({ pending: true } & ComponentProps<typeof PendingEntryShell>),
) {
  if (props.pending) {
    const { pending: _pending, ...bars } = props;
    return <PendingEntryShell {...bars} />;
  }
  const { pending: _resolved, ...shell } = props;
  return <ResolvedEntryShell {...shell} />;
}
