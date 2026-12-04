import type { ParsedComputerDive } from "@/lib/after-the-dive/computer-import";

/** A stored dive record with every fact blank but the ones a test names. */
export function storedDiveRecord(
  facts: Partial<Omit<ParsedComputerDive, "samples">>,
): Omit<ParsedComputerDive, "samples"> {
  return {
    sourceFormat: "uddf",
    sourceId: null,
    device: null,
    localStart: null,
    startInstant: null,
    offsetMinutes: null,
    durationSeconds: null,
    maxDepthMeters: null,
    gases: [],
    tanks: [],
    warnings: [],
    sourceUnits: { depth: null, temperature: null, pressure: null },
    ...facts,
  };
}
