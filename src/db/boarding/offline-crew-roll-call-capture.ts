import type { DbExecutor } from "@/db/client";
import {
  offlineRollCallWitnessEnabled,
  verifyRollCallWitness,
} from "@/lib/boarding/offline-roll-call-witness";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { offlineFrontierMatches } from "./offline-roll-call-frontier";
import { manifestRollCallReads } from "./roll-call-manifest-reads";
import { recountApplies, recountHasUnknownDay } from "./roll-call-recount";

type CrewContext = {
  shopId: string;
  tripId: string;
  personId: string;
  checkpoint: RollCallCheckpoint;
  meetingGeneration: number;
  incarnation: string;
};
type Proof = { snapshotId: string; witness: string; meetingDay: number };

/** Authenticate the context rendered to a live crew counter while the trip is locked. */
export async function liveCrewCaptureValid(
  db: DbExecutor,
  input: CrewContext,
  proof?: Proof,
  meetingDay?: number,
): Promise<boolean> {
  if (!offlineRollCallWitnessEnabled()) return true;
  const { causal, recount } = await manifestRollCallReads(db, input.shopId, input.tripId);
  const unknownDay = recountHasUnknownDay(recount, {
    shopId: input.shopId,
    tripId: input.tripId,
    subjectId: `crew:${input.personId}`,
  });
  const requires = recountApplies(recount, {
    shopId: input.shopId,
    tripId: input.tripId,
    subjectId: `crew:${input.personId}`,
    checkpoint: input.checkpoint,
    day: causal.meetingDay,
  });
  if (!requires && !unknownDay && !proof) return true;
  if (!proof || proof.meetingDay !== causal.meetingDay || meetingDay !== proof.meetingDay)
    return false;
  const witness = verifyRollCallWitness(proof.witness, {
    shopId: input.shopId,
    tripId: input.tripId,
    snapshotId: proof.snapshotId,
    subjectKind: "crew",
    subjectId: input.personId,
    checkpoint: input.checkpoint,
    meetingDay: proof.meetingDay,
  });
  const frontier =
    causal.contexts.get(`crew:${input.personId.toLowerCase()}/${input.checkpoint}`)
      ?.observedEvidenceIds ?? [];
  return (
    !!witness &&
    witness.meetingGeneration === input.meetingGeneration &&
    witness.originalPersonId === input.incarnation.toLowerCase() &&
    JSON.stringify([...frontier].sort()) === JSON.stringify(witness.frontier)
  );
}

/** Verify an offline crew witness before its capture can be considered for replay. */
export function offlineCrewWitness(input: CrewContext, proof?: Proof) {
  if (!proof) return null;
  const witness = verifyRollCallWitness(proof.witness, {
    shopId: input.shopId,
    tripId: input.tripId,
    snapshotId: proof.snapshotId,
    subjectKind: "crew",
    subjectId: input.personId,
    checkpoint: input.checkpoint,
    meetingDay: proof.meetingDay,
  });
  return witness &&
    witness.meetingGeneration === input.meetingGeneration &&
    witness.originalPersonId === input.incarnation.toLowerCase()
    ? witness
    : null;
}

/** A current offline frontier may advance only through observed descendants of this signed copy. */
export async function offlineCrewFrontierValid(
  db: DbExecutor,
  input: CrewContext & {
    snapshotId: string;
    meetingDay: number;
    captured: readonly string[];
    observed: readonly string[];
  },
): Promise<boolean> {
  const { causal, recount } = await manifestRollCallReads(db, input.shopId, input.tripId);
  if (
    causal.meetingDay !== input.meetingDay ||
    recountApplies(recount, {
      shopId: input.shopId,
      tripId: input.tripId,
      subjectId: `crew:${input.personId}`,
      checkpoint: input.checkpoint,
      day: input.meetingDay,
    })
  )
    return false;
  const current =
    causal.contexts.get(`crew:${input.personId.toLowerCase()}/${input.checkpoint}`)
      ?.observedEvidenceIds ?? [];
  return offlineFrontierMatches(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    checkpoint: input.checkpoint,
    meetingDay: input.meetingDay,
    subject: { personId: input.personId },
    snapshotId: input.snapshotId,
    captured: input.captured,
    current,
    observed: input.observed,
  });
}
