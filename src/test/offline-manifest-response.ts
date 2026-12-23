import { z } from "zod";

export const syncReceipt = z.looseObject({
  results: z.array(
    z.looseObject({
      clientEventId: z.string(),
      status: z.string(),
      reason: z.string().optional(),
    }),
  ),
});

const trip = z.looseObject({ id: z.string(), title: z.string() });

const rollCallContext = z.looseObject({
  conflict: z.boolean(),
  orderingUnknown: z.boolean(),
  observedEvidenceIds: z.array(z.string()),
});

const rollCallPerson = {
  rollCall: z.looseObject({ state: z.string() }).nullish(),
  rollCallContext: rollCallContext.nullish(),
};

const manifest = z.looseObject({
  checkpoint: z.string(),
  trip,
  divers: z.array(
    z.looseObject({
      bookingId: z.string(),
      medicalAlert: z.looseObject({ text: z.string().optional() }).optional(),
      ...rollCallPerson,
    }),
  ),
  crew: z.array(z.looseObject({ id: z.string(), ...rollCallPerson })),
});

export const upcomingResponse = z.looseObject({
  shop: z.looseObject({ slug: z.string() }),
  viewer: z.looseObject({ personId: z.string() }),
  mayHoldMedicalAlertWords: z.record(z.string(), z.boolean()),
  payloads: z.array(
    z.looseObject({
      snapshotId: z.string(),
      erasureEpochToken: z.string(),
      shop: z.looseObject({ slug: z.string() }),
      manifests: z.array(manifest),
    }),
  ),
});

export const refreshedReceipt = syncReceipt.extend({ refreshedManifests: upcomingResponse });

export const snapshotResponse = z.looseObject({
  snapshotId: z.string(),
  erasureEpochToken: z.string(),
});

export const medicalAlertsResponse = z.looseObject({
  words: z.record(z.string(), z.looseObject({ text: z.string(), release: z.string() })),
  savedBy: z.looseObject({}),
});
