import { z } from "zod";

export const syncRequest = z.looseObject({
  events: z.array(z.looseObject({ clientEventId: z.string() })).optional(),
  refreshTripId: z.string().optional(),
});

export const syncAnswer = z.looseObject({
  results: z.array(z.looseObject({ status: z.string(), reason: z.string().nullish() })),
});

export const upcomingAnswer = z.looseObject({
  payloads: z.array(
    z.looseObject({
      snapshotId: z.string().optional(),
      erasureEpochToken: z.string().optional(),
      rollCallMeetingDay: z.number().optional(),
      rollCallWitnesses: z.record(z.string(), z.string()).optional(),
      manifests: z.array(
        z.looseObject({
          trip: z.looseObject({ id: z.string() }),
          checkpoint: z.string(),
          divers: z.array(z.looseObject({ bookingId: z.string(), fullName: z.string() })),
          crew: z.array(z.looseObject({ id: z.string(), fullName: z.string() })),
        }),
      ),
    }),
  ),
});

export const eveningAnswer = z.looseObject({
  departures: z.array(z.looseObject({ id: z.string() })),
});

export const emailPreviews = z.looseObject({
  previews: z.array(
    z.looseObject({ kind: z.string(), message: z.looseObject({ html: z.string() }) }),
  ),
});
