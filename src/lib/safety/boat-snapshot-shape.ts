import { z } from "zod";
import { wordOf } from "@/lib/platform/word-shape";
import type { BoatSafetyNotice } from "@/lib/safety/boat-safety";

type NoticeOf<Code extends BoatSafetyNotice["code"]> = Extract<BoatSafetyNotice, { code: Code }>;

export const boatPaperRecord = z.strictObject({
  certifiedPassengers: z.number().nullable(),
  certifiedTotalPersons: z.number().nullable(),
  coiExpiresOn: z.string().nullable(),
  inspectionDueOn: z.string().nullable(),
  registrationExpiresOn: z.string().nullable(),
  insuranceExpiresOn: z.string().nullable(),
});

export const boatRadioRecord = z.strictObject({
  callSign: z.string().nullable(),
  mmsi: z.string().nullable(),
  workingChannel: z.string().nullable(),
});

const headCount = { limit: z.number(), counted: z.boolean() };
const dueDate = { dueOn: z.string(), expired: z.boolean(), days: z.number() };
const kitUnit = {
  gearItemId: z.string(),
  label: z.string(),
  kind: wordOf<NoticeOf<"kit_clock">["kind"]>(),
};

export const boatNoticeRecords: z.ZodType<BoatSafetyNotice[], BoatSafetyNotice[]> = z.array(
  z.discriminatedUnion("code", [
    z.object({ code: z.literal("over_certificate"), passengers: z.number(), ...headCount }),
    z.object({ code: z.literal("over_total_persons"), persons: z.number(), ...headCount }),
    z.object({
      code: z.literal("kit_missing"),
      kind: wordOf<NoticeOf<"kit_missing">["kind"]>(),
    }),
    z.object({
      code: z.literal("paper"),
      paper: wordOf<NoticeOf<"paper">["paper"]>(),
      ...dueDate,
      beforeDeparture: z.literal(true).optional(),
    }),
    z.object({
      code: z.literal("kit_clock"),
      ...kitUnit,
      clock: wordOf<NoticeOf<"kit_clock">["clock"]>(),
      ...dueDate,
    }),
    z.object({ code: z.literal("kit_off_service"), ...kitUnit }),
  ]),
);
