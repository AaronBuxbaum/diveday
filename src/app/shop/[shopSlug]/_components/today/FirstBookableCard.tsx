import Link from "next/link";
import { Copyable } from "@/components/Copyable";
import { tapTargetLinkClass } from "@/components/ui/button";
import { TONE_PANEL_LG_CLASS } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";

export type FirstBookableCardCopy = {
  // copy-type-ok: there when the rule was set
  heading: string;
  // copy-type-ok: there when the rule was set
  body: string;
  // copy-type-ok: there when the rule was set
  linkLabel: string;
  // copy-type-ok: there when the rule was set
  copy: string;
  // copy-type-ok: there when the rule was set
  copied: string;
  // copy-type-ok: there when the rule was set
  copyFailed: string;
  // copy-type-ok: there when the rule was set
  viewAsDiver: string;
};

/** The moment a shop becomes bookable, said out loud. */
export function FirstBookableCard({
  scheduleUrl,
  scheduleHref,
  copy,
}: {
  /** Absolute when APP_HOST is configured; falls back to the bare path. */
  scheduleUrl: string;
  /** Always the path — what the in-app "see it" link navigates to. */
  scheduleHref: string;
  copy: FirstBookableCardCopy;
}) {
  return (
    // `mb-10`, the spine's own `gap-10` (`DaySpine`): the card is one more block in the column it
    // stands over, so it sits as far from the first station as the stations sit from each other.
    <section
      aria-labelledby="first-bookable-heading"
      // The stations' `lg` inset, on the bed they sit on.
      className={`mb-10 ${TONE_PANEL_LG_CLASS} border-success/30 bg-success/5`}
    >
      <h2 id="first-bookable-heading" className={SECTION_TITLE_CLASS}>
        {copy.heading}
      </h2>
      <p className="mt-1 text-sm text-muted">{copy.body}</p>
      <Copyable
        className="mt-4"
        value={scheduleUrl}
        label={copy.linkLabel}
        copyLabel={copy.copy}
        copiedLabel={copy.copied}
        failedLabel={copy.copyFailed}
      />
      <p className="mt-5 flex h-5 items-center text-sm">
        <Link
          href={scheduleHref}
          className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
        >
          {copy.viewAsDiver}
        </Link>
      </p>
    </section>
  );
}
