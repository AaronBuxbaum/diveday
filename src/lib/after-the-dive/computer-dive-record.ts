import { z } from "zod";

/** A user-chosen logbook origin, never proof that the vendor produced an uploaded file. */
export const COMPUTER_LOGBOOK_PROVIDERS = [
  "generic",
  "oceanic",
  "padi",
  "ssi",
  "garmin",
  "shearwater",
  "subsurface",
  "suunto",
] as const;

/** Parsed evidence only: no field is an operational safety input. */
export const computerSample = z.strictObject({
  seconds: z.number(),
  depthMeters: z.number(),
  temperatureC: z.number().optional(),
});
export const computerGas = z.strictObject({
  id: z.string(),
  oxygenFraction: z.number().nullable(),
  heliumFraction: z.number().nullable(),
});
const computerTank = z.strictObject({
  gasId: z.string().nullable(),
  volumeLiters: z.number().nullable(),
  startPressureBar: z.number().nullable(),
  endPressureBar: z.number().nullable(),
});
export const computerDiveRecord = z.strictObject({
  importSource: z
    .strictObject({ provider: z.enum(COMPUTER_LOGBOOK_PROVIDERS), beta: z.literal(true) })
    .optional(),
  csvMapping: z
    .strictObject({
      columns: z.strictObject({
        date: z.string(),
        time: z.string().optional(),
        duration: z.string().optional(),
        maxDepth: z.string().optional(),
        utcOffset: z.string().optional(),
        device: z.string().optional(),
        sourceId: z.string().optional(),
      }),
      dateFormat: z.enum(["iso", "dmy", "mdy"]),
      durationUnit: z.enum(["seconds", "minutes"]),
      depthUnit: z.enum(["m", "ft"]),
    })
    .optional(),
  archiveEntry: z.string().optional(),
  archiveEntryHash: z.string().optional(),
  archiveEntryRecordIndex: z.number().optional(),
  archiveIgnoredEntries: z.number().optional(),
  sourceFormat: z.enum(["uddf", "subsurface", "csv", "fit"]),
  sourceId: z.string().nullable(),
  device: z.string().nullable(),
  deviceId: z.string().nullable().optional(),
  recordingIndex: z.number().optional(),
  localStart: z.string().nullable(),
  localDate: z.string().optional(),
  startInstant: z.string().nullable(),
  offsetMinutes: z.number().nullable(),
  durationSeconds: z.number().nullable(),
  maxDepthMeters: z.number().nullable(),
  gases: z.array(computerGas),
  tanks: z.array(computerTank),
  warnings: z.array(z.string()),
  sourceUnits: z.strictObject({
    depth: z.enum(["m", "ft"]).nullable(),
    temperature: z.enum(["K", "C", "F"]).nullable(),
    pressure: z.enum(["Pa", "bar", "psi"]).nullable(),
  }),
});
