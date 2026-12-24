import { z } from "zod";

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
