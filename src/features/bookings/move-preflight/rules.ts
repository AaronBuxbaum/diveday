/**
 * A read-only advisory of what moving a departure would touch; `moveTrip` stays authoritative and `gear_reservations_no_overlap` enforces gear. Empty sections are omitted.
 * Refusals follow `moveTrip`'s order: `not_scheduled`, then `already_sailed`. Crew clashes, away blocks and turnarounds inform, never block.
 */

/** Flat counts; filled in by `./store.ts`, worded by the staff bundle. */
export type MovePreflightFacts = {
  /** Bookings already sent this date (confirmation or reminders). A confirmation is once-only (`ONCE_ONLY_DELIVERY_KINDS`), so the reschedule notice tells them. */
  toldSeats: number;
  /** The exact set `rewindowTripGearReservations` will carry across. */
  gearReserved: number;
  /** Paid only: an open invoice is unaffected by a move. */
  paidOrders: number;
  cancellationWindowHours: number | null;
  /** Divers' and crew's; any at all and `moveTrip` refuses with `already_sailed`. */
  rollCallEvidence: number;
  scheduled: boolean;
  /** Final return closes the departure even when no roll call was recorded. */
  finished?: boolean;
  /** Same-hull overlaps at the proposed time (`boatMoveClashes`, H-20260916-may-one-hull-carry). Empty until a time is chosen. */
  boatClashes: readonly { boat: string; departure: string }[];
  /** Empty until a target time exists. */
  crewClashes: readonly { name: string; departure: string }[];
  /** Advisory only. */
  crewAway: readonly string[];
  /** Closer than the minimum gap without overlapping; information only. The clash rule stays H-20260916-may-one-hull-carry's half-open overlap. */
  turnarounds: readonly MoveTurnaround[];
};

export type MoveTurnaround = {
  kind: "boat" | "crew";
  name: string;
  departure: string;
  minutes: number;
};

export const DEFAULT_MIN_TURNAROUND_MINUTES = 30;

export const MIN_TURNAROUND_LIMITS = { min: 0, max: 240 } as const;

export function parseMinTurnaroundMinutes(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const minutes = Number(raw);
  if (!Number.isInteger(minutes)) return null;
  if (minutes < MIN_TURNAROUND_LIMITS.min || minutes > MIN_TURNAROUND_LIMITS.max) return null;
  return minutes;
}

type Window = { startsAt: Date; endsAt: Date };

/**
 * The tightest leg-to-leg gap under `minGapMinutes`, else null. Null on any overlap: that is a clash, said elsewhere.
 * Nose to tail (zero) speaks here, since no boat turns around in no time, and is not a clash.
 */
export function turnaroundGapMinutes(
  moved: readonly Window[],
  other: readonly Window[],
  minGapMinutes: number,
): number | null {
  if (minGapMinutes <= 0) return null;
  const minGapMs = minGapMinutes * 60_000;
  let tightest: number | null = null;
  for (const a of moved) {
    for (const b of other) {
      if (a.startsAt < b.endsAt && a.endsAt > b.startsAt) return null;
      const gapMs =
        b.startsAt >= a.endsAt
          ? b.startsAt.getTime() - a.endsAt.getTime()
          : a.startsAt.getTime() - b.endsAt.getTime();
      if (gapMs < minGapMs && (tightest === null || gapMs < tightest)) tightest = gapMs;
    }
  }
  return tightest === null ? null : Math.floor(tightest / 60_000);
}

export type MovePreflightSection =
  | { kind: "boat"; clashes: readonly { boat: string; departure: string }[] }
  | { kind: "crew"; clashes: readonly { name: string; departure: string }[] }
  | { kind: "crewAway"; names: readonly string[] }
  | { kind: "turnaround"; items: readonly MoveTurnaround[] }
  | {
      kind: "told";
      reminded: number;
    }
  | { kind: "gear"; count: number }
  | { kind: "money"; paid: number; cancellationWindowHours: number | null };

/** `blocked` mirrors `MoveTripOutcome`'s refusal codes, so the panel says up front what the redirect would. */
export type MovePreflight = {
  blocked: "already_sailed" | "not_scheduled" | null;
  sections: MovePreflightSection[];
};

/** Ordered reasons to stop, then costs, widest to narrowest. A blocked departure still reports its sections: they are why the refusal matters. */
export function composeMovePreflight(facts: MovePreflightFacts): MovePreflight {
  const sections: MovePreflightSection[] = [];

  if (facts.boatClashes.length > 0) sections.push({ kind: "boat", clashes: facts.boatClashes });
  if (facts.crewClashes.length > 0) sections.push({ kind: "crew", clashes: facts.crewClashes });
  if (facts.crewAway.length > 0) sections.push({ kind: "crewAway", names: facts.crewAway });
  if (facts.turnarounds.length > 0) {
    sections.push({ kind: "turnaround", items: facts.turnarounds });
  }

  if (facts.toldSeats > 0) sections.push({ kind: "told", reminded: facts.toldSeats });
  if (facts.gearReserved > 0) sections.push({ kind: "gear", count: facts.gearReserved });
  // A cancellation window matters only when money has been paid.
  if (facts.paidOrders > 0) {
    sections.push({
      kind: "money",
      paid: facts.paidOrders,
      cancellationWindowHours: facts.cancellationWindowHours,
    });
  }

  return { blocked: blockedReason(facts), sections };
}

/** `moveTrip`'s questions in its order (status, then evidence), so a preview never promises a move the mutation refuses. */
function blockedReason(facts: MovePreflightFacts): MovePreflight["blocked"] {
  if (!facts.scheduled) return "not_scheduled";
  if (facts.finished || facts.rollCallEvidence > 0) return "already_sailed";
  return null;
}
