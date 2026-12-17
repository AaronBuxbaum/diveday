import type { PrepLine, PrepLineDiver } from "@/lib/trips/dive-prep";

/** One diver whose pieces are all fitted in person, said once. */
export type FitAtCheckInRow = {
  /** Keyed on the booking, so two namesakes stay two rows. */
  diver: PrepLineDiver;
  /** The pieces, in the rack's order the lines already carry. */
  lines: PrepLine[];
};

/**
 * **"Fit at check-in" once per diver**. The by-item packing list grouped a fit-in-person piece into
 * a line of its own per kind, so a flagged diver read "Fit at check-in" on every piece of their
 * kit.
 */
export function foldFitAtCheckIn(lines: readonly PrepLine[]): {
  lines: PrepLine[];
  fits: FitAtCheckInRow[];
} {
  const plain: PrepLine[] = [];
  const byBooking = new Map<string, FitAtCheckInRow>();
  for (const line of lines) {
    if (!line.fitAtCheckIn) {
      plain.push(line);
      continue;
    }
    for (const diver of line.divers) {
      const row = byBooking.get(diver.bookingId) ?? { diver, lines: [] };
      row.lines.push({ ...line, count: 1, divers: [diver] });
      byBooking.set(diver.bookingId, row);
    }
  }
  return { lines: plain, fits: [...byBooking.values()] };
}
