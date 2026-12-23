import { z } from "zod";
import type {
  OfflineArrivalEvent,
  OfflineChecklistEvent,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_EVENT_STATUSES } from "@/lib/boarding/roll-call";

const queued = {
  clientEventId: z.string(),
  snapshotId: z.string(),
  snapshotSavedAt: z.string(),
  tripId: z.string(),
  occurredAt: z.string(),
  syncStatus: z.enum(["pending", "applied", "rejected"]),
};

const rollCallEvent: z.ZodType<OfflineRollCallEvent> = z.looseObject({
  ...queued,
  bookingId: z.string().optional(),
  crewPersonId: z.string().optional(),
  checkpoint: z.enum([
    "departure",
    "after_dive_1",
    "after_dive_2",
    "after_dive_3",
    "after_dive_4",
    "after_dive_5",
  ]),
  status: z.enum(ROLL_CALL_EVENT_STATUSES),
});

const checklistEvent: z.ZodType<OfflineChecklistEvent> = z.looseObject({
  ...queued,
  checklistItemId: z.string(),
  status: z.enum(["checked", "cleared"]),
  note: z.string().nullable(),
});

const arrivalEvent: z.ZodType<OfflineArrivalEvent> = z.looseObject({
  ...queued,
  bookingId: z.string(),
  status: z.enum(["arrived", "cleared"]),
});

const syncRequest = z.looseObject({
  events: z.array(rollCallEvent),
  checklistEvents: z.array(checklistEvent),
  arrivalEvents: z.array(arrivalEvent),
  refreshTripId: z.string(),
  includeStoredInstants: z.literal(true),
  includeCausalSnapshots: z.literal(true),
});

export function offlineSyncRequest(body: unknown) {
  return syncRequest.parse(body);
}
