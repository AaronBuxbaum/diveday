import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import type { DiverTranslator } from "@/i18n/messages";

/** One departure as a card. */
export function DepartureCard({
  title,
  when,
  site,
  price,
  seats,
  href,
  waitlist,
  unavailable,
  scheduleHref,
  t,
}: {
  title: string;
  when: string;
  site: string | null;
  price: string | null;
  seats: { text: string; full: boolean };
  href: string;
  /** The shop keeps a wait list, so a full boat offers to tell the diver. */
  waitlist: boolean;
  unavailable: string | null;
  scheduleHref: string;
  t: DiverTranslator;
}) {
  return (
    <article className="flex flex-col gap-2 rounded-panel border border-border bg-surface p-4 shadow-bed">
      <h2 className="font-brand-display text-base font-semibold">{title}</h2>
      <p className="text-sm tabular-nums">{when}</p>
      {site ? <p className="text-sm text-muted">{site}</p> : null}
      {unavailable ? <p className="text-sm text-muted">{unavailable}</p> : null}
      <div className="mt-auto flex items-center justify-between gap-3 pt-2">
        <span>
          {price ? <span className="font-semibold tabular-nums">{price}</span> : null}
          {!unavailable ? (
            <span className="text-sm">
              {price ? " · " : ""}
              <span className="text-muted">{seats.text}</span>
            </span>
          ) : null}
        </span>
        {unavailable ? (
          <Link
            href={scheduleHref}
            target="_top"
            className={buttonClass({ size: "sm", variant: "secondary" })}
          >
            {t("schedule.embedSeeFullSchedule")}
          </Link>
        ) : !seats.full ? (
          <Link href={href} target="_top" className={buttonClass({ size: "sm" })}>
            {t("embed.book")}
          </Link>
        ) : waitlist ? (
          <Link
            href={href}
            target="_top"
            className="text-sm font-medium text-primary hover:underline focus-visible:focus-ring"
          >
            {t("embed.askToBeTold")}
          </Link>
        ) : null}
      </div>
    </article>
  );
}
