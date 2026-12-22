import { z } from "zod";
import { recordRollCall } from "@/db/boarding/manifests";
import { buildOfflineManifestCopies } from "@/features/boarding/offline-manifest-snapshots";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import {
  offlineRollCallWitnessEnabled,
  verifyRollCallWitness,
} from "@/lib/boarding/offline-roll-call-witness";

const checkpoint = z.union([z.literal("departure"), z.string().regex(/^after_dive_[1-5]$/)]);
const confirmation = z.object({
  tripId: z.string().uuid(),
  bookingId: z.string().uuid(),
  checkpoint,
  status: z.enum(["boarded", "not_boarded"]),
  snapshotId: z.string().uuid(),
  meetingDay: z.number().int().min(0),
  witness: z.string().min(1).max(16000),
  originalWitness: z.string().min(1).max(16000),
  originalSnapshotId: z.string().uuid(),
  originalMeetingDay: z.number().int().min(0),
  confirmationId: z.string().uuid(),
  confirmed: z.literal(true),
});

const witnessesOnly = () =>
  offlineRollCallWitnessEnabled()
    ? undefined
    : Response.json({ error: "unavailable" }, { status: 404, headers: STAFF_API_NO_STORE });

/** Read the current roster and freshly issued context for an explicit review. */
export const GET = staffApiRoute({
  before: witnessesOnly,
  run: async ({ request, db, shop, user }) => {
    const tripId = z.string().uuid().safeParse(new URL(request.url).searchParams.get("tripId"));
    if (!tripId.success)
      return Response.json(
        { error: "invalid_request" },
        { status: 400, headers: STAFF_API_NO_STORE },
      );
    const result = await buildOfflineManifestCopies(db, shop, user.personId, [tripId.data]);
    const current = result.payloads[0];
    if (!current)
      return Response.json({ error: "not_found" }, { status: 404, headers: STAFF_API_NO_STORE });
    return Response.json({ current }, { headers: STAFF_API_NO_STORE });
  },
});

/** A staff confirmation is a new live mark; the original device event is never replayed here. */
export const POST = staffApiRoute({
  before: witnessesOnly,
  run: async ({ request, db, shop, user }) => {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
      return Response.json(
        { error: "json_required" },
        { status: 415, headers: STAFF_API_NO_STORE },
      );
    const parsed = confirmation.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return Response.json(
        { error: "invalid_request" },
        { status: 400, headers: STAFF_API_NO_STORE },
      );
    const input = parsed.data;
    const scope = {
      shopId: shop.id,
      tripId: input.tripId,
      snapshotId: input.snapshotId,
      subjectKind: "seat" as const,
      subjectId: input.bookingId,
      checkpoint: input.checkpoint,
      meetingDay: input.meetingDay,
    };
    const witness = verifyRollCallWitness(input.witness, scope);
    const result = await recordRollCall(db, {
      shopId: shop.id,
      tripId: input.tripId,
      bookingId: input.bookingId,
      recordedByPersonId: user.personId,
      checkpoint: input.checkpoint as "departure" | `after_dive_${1 | 2 | 3 | 4 | 5}`,
      status: input.status,
      source: "live",
      clientEventId: input.confirmationId,
      observedEvidenceIds: witness?.frontier ?? [],
      reconcilesEvidence: true,
      meetingDay: input.meetingDay,
      offlineSnapshotId: input.snapshotId,
      reviewWitness: input.witness,
      reviewOriginalWitness: input.originalWitness,
      reviewOriginalSnapshotId: input.originalSnapshotId,
      reviewOriginalMeetingDay: input.originalMeetingDay,
    });
    if (!result.ok)
      return Response.json(
        {
          error: result.reason,
          ...(result.notApplied
            ? { status: "not_applied", confirmationId: input.confirmationId }
            : {}),
        },
        {
          status: result.reason === "staff_not_found" ? 401 : 409,
          headers: STAFF_API_NO_STORE,
        },
      );
    return Response.json(
      {
        status: result.duplicate ? "duplicate" : "applied",
        eventId: result.eventId,
        confirmationId: input.confirmationId,
      },
      { headers: STAFF_API_NO_STORE },
    );
  },
});
