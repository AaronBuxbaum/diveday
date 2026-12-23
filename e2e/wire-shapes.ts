import { z } from "zod";

export const syncRequest = z.object({
  events: z.array(z.object({ clientEventId: z.string() })).optional(),
  refreshTripId: z.string().optional(),
});

export const syncAnswer = z.object({
  results: z.array(z.object({ status: z.string(), reason: z.string().nullish() })),
});

export const upcomingAnswer = z.object({
  payloads: z.array(
    z.object({
      snapshotId: z.string().optional(),
      erasureEpochToken: z.string().optional(),
      rollCallMeetingDay: z.number().optional(),
      rollCallWitnesses: z.record(z.string(), z.string()).optional(),
      manifests: z.array(
        z.object({
          trip: z.object({ id: z.string() }),
          checkpoint: z.string(),
          divers: z.array(z.object({ bookingId: z.string(), fullName: z.string() })),
          crew: z.array(z.object({ id: z.string(), fullName: z.string() })),
        }),
      ),
    }),
  ),
});

export const eveningAnswer = z.object({ departures: z.array(z.object({ id: z.string() })) });

export const emailPreviews = z.object({
  previews: z.array(z.object({ kind: z.string(), message: z.object({ html: z.string() }) })),
});
