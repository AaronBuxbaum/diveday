import type { ReactNode } from "react";

/** **Filling** (ADR 20261117-trip-page-clock): the owner's phase, until the day before. */
export function FillingPhase({ guests }: { guests: ReactNode }) {
  return (
    <div data-phase-panel="filling" className="space-y-6 sm:space-y-10">
      {guests}
    </div>
  );
}
