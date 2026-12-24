import Link from "next/link";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { CLOCK_PHASES, type ClockPhase, phaseStanding } from "@/lib/trips/trip-clock";

/** **The five phases of one trip, one at a time** (ADR 20261117-trip-page-clock). */
export function TripPhaseStrip({
  shopSlug,
  tripId,
  current,
  shown,
  whens,
  t,
}: {
  shopSlug: string;
  tripId: string;
  /** The phase the trip is in now; `null` for a cancelled trip. */
  current: ClockPhase | null;
  /** The phase on screen, or `null` when the screen is not a phase (Gear). */
  shown: ClockPhase | null;
  /** The line under each phase (`phaseWhenTexts`). */
  whens: Record<ClockPhase, string | null>;
  t: StaffTranslator;
}) {
  const root = shopPath(shopSlug, "trips", tripId);
  const hrefOf = (phase: ClockPhase) => (phase === current ? root : `${root}?phase=${phase}`);
  return (
    <div data-trip-phases="">
      <nav aria-label={t("trips.clock.label")}>
        <ol className="grid grid-cols-5 gap-1.5 sm:gap-2">
          {CLOCK_PHASES.map((phase) => {
            const standing = phaseStanding(phase, current);
            const onScreen = phase === shown;
            const when = whens[phase];
            return (
              <li key={phase} className="flex min-w-0">
                <Link
                  href={hrefOf(phase)}
                  aria-current={onScreen ? "page" : undefined}
                  data-phase={phase}
                  data-standing={standing}
                  className="group flex min-h-11 min-w-0 grow flex-col gap-2 rounded-sm pb-1 focus-visible:focus-ring"
                >
                  <span
                    aria-hidden="true"
                    className={`h-1 w-full rounded-full ${
                      standing === "done"
                        ? "bg-success"
                        : standing === "now"
                          ? "bg-primary"
                          : "bg-border group-hover:bg-border-strong"
                    }`}
                  />
                  <span
                    className={`text-center text-sm sm:text-start ${
                      onScreen
                        ? "font-semibold text-primary"
                        : standing === "ahead"
                          ? "text-muted group-hover:text-foreground"
                          : "font-medium text-foreground"
                    }`}
                  >
                    <span aria-hidden="true" className="sm:hidden">
                      {t(`trips.clock.short.${phase}`)}
                    </span>
                    <span className="sr-only sm:not-sr-only">
                      {t(`trips.clock.phases.${phase}`)}
                    </span>
                  </span>
                  {when ? (
                    <span className="hidden truncate text-xs text-muted tabular-nums sm:block">
                      {when}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ol>
      </nav>
      {current && shown !== current ? (
        <p className="mt-2 text-sm">
          <Link href={root} className="font-medium text-primary hover:underline">
            {t("trips.clock.backToNow", { phase: t(`trips.clock.phases.${current}`) })}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
