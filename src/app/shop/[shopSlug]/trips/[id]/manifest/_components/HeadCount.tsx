import { FIGURE_DIAL_CLASS } from "@/components/ui/typography";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * The count that fills — Reef's second moment (ADR 20260901-diveday-reimagined,
 * slice 13h), on the one surface that counts heads.
 *
 * The roll call's head count is drawn as a round figure whose water rises a
 * little with every diver counted **aboard**, and stands at the brim only when
 * everyone who went out is back. The figure is exact and tabular the whole
 * way; **the fill never says anything the number and the words do not.** It is
 * `aria-hidden` decoration behind a `role="progressbar"` that carries the real
 * values and the sentence ("7 of 8 divers aboard"), the same words stand
 * beside the figure at reading size for sighted eyes, and the panel's heading
 * says "Roll call complete" in words — colour and water level never carry a
 * state alone, which is the safety floor every roll-call surface keeps.
 *
 * **Aboard, never "recorded"** (dive-domain review 20260902). The first cut
 * raised the water on *has a result*, which a diver marked **not back aboard**
 * also has — so eight out, seven back and one missing drew a full glass at the
 * exact moment the page holds its loudest fact. The water counts `boarded`,
 * and after a dive the glass is *who went out* rather than who bought a seat
 * (glossary, "Roll-call checkpoint"): a diver who never left the dock does not
 * keep the figure short all day. A missing diver holds the water under the
 * brim by construction.
 *
 * Two rules from the ADR's tables, held here rather than remembered: the water
 * is `shallows` — the token Reef minted for exactly this, "water fills that
 * carry no fact" — and never coral (no coral on a manifest or a roll call —
 * the canvas's coral bubble at the brim was drawn for a surface that allows
 * one, and this is not it), and there is no drawing in it (no illustration on
 * a roll call either — a water level is a fill, not a creature).
 *
 * The rise is a `scaleY` transition, never a `height`: principle 5's
 * transform-only rule, the same reason `ProgressBar` scales its sheets. The
 * reduced-motion kill-switch in `globals.css` zeroes the transition, so that
 * reader sees the level step. The numbers are passed through unclamped — on a
 * safety surface a bad count should *look* bad rather than fill a glass — and
 * only the fill's fraction is bounded, since the water cannot leave the glass.
 */
export function HeadCount({
  aboard,
  out,
  blocked = 0,
  blockedAboard = 0,
  t,
  people = false,
  overCertificate = null,
  overTotalPersons = null,
  statusLine = null,
  className = "",
}: {
  /** Divers with an *aboard* result at this checkpoint. */
  aboard: number;
  /** The population the count is about: everyone at the dock, or everyone who went out. */
  out: number;
  /**
   * Blocked divers still to decide about (`summary.blockedUndecided`), said
   * beside the count — the dock only; the caller passes 0 after a dive, where
   * blocked gates nothing.
   */
  blocked?: number;
  /** Blocked divers the crew marked aboard anyway (`summary.blockedAboard`); the dock only. */
  blockedAboard?: number;
  t: StaffTranslator;
  /**
   * The boat carries snorkelers or riders too (ADR
   * 20261007-participant-types), so the sentence counts people, not divers.
   * The figure is the same either way: everyone aboard is counted.
   */
  people?: boolean;
  /**
   * More passengers counted aboard than the boat's certificate allows
   * (`passengersAboveCertificateAboard`, src/lib/safety/boat-safety.ts). The sale is
   * refused above it (H-20261009-certificate-caps-seats); the rail never is, so the count says it: the
   * figure goes danger and a line names the limit. Crew are not passengers and
   * are never in it.
   */
  overCertificate?: { limit: number } | null;
  /**
   * More people counted aboard, crew included, than the certificate's total
   * persons (`personsAboveTotalPersonsAboard`, dive-domain review D2). Same
   * danger, its own line; it caps no sale.
   */
  overTotalPersons?: { limit: number } | null;
  /**
   * What is still open when nothing is an emergency — "3 crew members still
   * to call", "All accounted for" — as the count's own last row (visual
   * review 2026-10-24, B53). It floated under the card; inside it, the crew
   * still to call sit with the head count they belong to.
   */
  statusLine?: string | null;
  className?: string;
}) {
  const over = overCertificate !== null || overTotalPersons !== null;
  // Bounded for the pixels only: an empty glass stands at zero rather than
  // dividing by it, and the water cannot rise past the brim.
  const fraction = out > 0 ? Math.min(1, Math.max(0, aboard / out)) : 0;
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`.trim()}>
      <div
        role="progressbar"
        aria-label={t("manifest.progressAriaLabel")}
        aria-valuemin={0}
        aria-valuemax={out}
        aria-valuenow={aboard}
        aria-valuetext={
          people
            ? t("participants.headCount.aboardOfTotalPeople", { aboard, total: out })
            : t("manifest.aboardOfTotal", { aboard, total: out })
        }
        className={`relative aspect-square w-20 max-w-full shrink-0 overflow-hidden rounded-full bg-surface-sunken ${
          over ? "border-2 border-danger" : "border border-border"
        }`}
      >
        <div
          aria-hidden="true"
          data-head-count-water
          className="absolute inset-0 origin-bottom bg-shallows transition-transform duration-300 ease-out-soft"
          style={{ transform: `scaleY(${fraction})` }}
        />
        {/* The figure sits over the water, not in it: the number is the fact
            and the water is its shape (principle 9). */}
        <span
          className={`absolute inset-0 flex items-center justify-center ${FIGURE_DIAL_CLASS}${
            over ? " text-danger" : ""
          }`}
        >
          {aboard}
        </span>
      </div>
      {/* The rest of the sentence, at reading size and outside the glass: a
          count is critical text on a roll call (principles.md §1, 16px), and a
          caption that straddled the water line inside an 80px circle was
          neither. `aria-hidden`: the progressbar's own text already says it. */}
      {/* **The headline never reassures over a blocked row** (UX audit
          2026-10-07, item 16). "8 of 8 divers aboard" stood at the top of a
          roster with three rows reading Blocked, and the count of them was a
          sentence in the half of the panel that scrolls away. It is the
          count's own next line now, in the danger the rows wear, pinned with
          the figure it qualifies. Two facts, never one sum: a blocked diver
          still to decide about, and — louder — one the crew marked aboard
          anyway. A blocked diver left ashore or released by the desk is
          settled, and outside the total above, so neither counts them.
          The words are not `aria-hidden`: the progressbar's text says the
          count, and these say what the count does not. */}
      <div className="min-w-0 text-base font-semibold tabular-nums">
        <p aria-hidden="true">
          {people
            ? t("participants.headCount.ofTotalAboardPeople", { total: out })
            : t("manifest.ofTotalAboard", { total: out })}
        </p>
        {overCertificate ? (
          <p className="font-bold text-danger">
            {t("manifest.headCountOverCertificate", { limit: overCertificate.limit })}
          </p>
        ) : null}
        {overTotalPersons ? (
          <p className="font-bold text-danger">
            {t("manifest.headCountOverTotalPersons", { limit: overTotalPersons.limit })}
          </p>
        ) : null}
        {blockedAboard > 0 ? (
          <p className="font-bold text-danger">
            {t("manifest.headCountBlockedAboard", { count: blockedAboard })}
          </p>
        ) : null}
        {blocked > 0 ? (
          <p className="font-bold text-danger">
            {t("manifest.headCountBlocked", { count: blocked })}
          </p>
        ) : null}
        {/* Stays mounted while empty, so a change is announced when one arrives. */}
        <p className="text-muted" aria-live="polite">
          {statusLine}
        </p>
      </div>
    </div>
  );
}
