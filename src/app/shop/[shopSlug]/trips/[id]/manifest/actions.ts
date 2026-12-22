"use server";

import { z } from "zod";
import { type ExecutedDiveRefusal, upsertExecutedDive } from "@/db/after-the-dive/executed-dives";
import {
  addBuddyTeamMember,
  type BuddyTeamMemberInput,
  type BuddyTeamRefusal,
  dissolveBuddyTeam,
  formBuddyTeam,
  formPartyTeams,
  planPartyTeams,
  removeBuddyTeamMember,
} from "@/db/boarding/buddy-teams";
import { recordCrewRollCall, recordRollCall } from "@/db/boarding/manifests";
import { recordPreDepartureCheck } from "@/db/boarding/pre-departure-check";
import { addInternalNote } from "@/db/platform/operations";
import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import { getShopById } from "@/db/shop-setup/shops";
import { markTripCaughtUp } from "@/db/trips/trip-read-marks";
import type { RollCallResult } from "@/features/boarding/manifest-deck";
import { latestOfflineManifestSnapshotRevisions } from "@/features/boarding/offline-manifest-snapshots";
import { answerSnag, noteSnag } from "@/features/crew-and-boats/boat-snags";
import { allValues, single } from "@/features/platform/form-parse";
import {
  type ActionContext,
  defineAction,
  defineAnswer,
  land,
} from "@/features/platform/server-action";
import { deleteTripSighting, recordTripSighting } from "@/features/sites/trip-sightings";
import { recordTripStage } from "@/features/trips/trip-stages";
import { teamUpRefusal } from "@/lib/boarding/party-teams";
import { SNAG_NOTE_MAX } from "@/lib/boarding/pre-departure-check";
import { trackEvent } from "@/lib/platform/analytics";
import { UUID_SOURCE } from "@/lib/platform/uuid";
import { depthToMeters, MAX_ENTERED_DEPTH_METERS } from "@/lib/sites/depth-units";
import { nowDate } from "@/lib/time/clock";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { PLAN_CHANGE_NOTE_MAX, PLAN_CHANGE_REASONS } from "@/lib/trips/plan-change";
import { TRIP_STAGES } from "@/lib/trips/trip-stages";
import { formShowedSpecies } from "./_components/species-shown";
import { buddyActLandsAt } from "./buddy-landing";
import {
  type ManifestActionContext,
  manifestCheckpoint,
  manifestSighting,
  manifestTrip,
} from "./manifest-bound";
import { crewRollCallSchema, rollCallSchema } from "./roll-call-causal-fields";
import { supersededOr } from "./roll-call-undo";

/*
 * The manifest's writes, each a declaration bound to its departure (and checkpoint) through
 * `./manifest-bound.ts`.
 */

/** The manifest route these actions revalidate. */
function manifestPath({ path }: ActionContext, tripId: string): string {
  return path("trips", tripId, "manifest");
}

/** Where a buddy-team act lands: `buddyActLandsAt`, under the session's shop. */
function manifestBack(ctx: ActionContext, bound: ManifestActionContext): string {
  return buddyActLandsAt({ ...bound, shopSlug: ctx.shopSlug });
}

const executedDiveSchema = z.object({
  diveNumber: z.coerce.number().int().min(1).max(20),
  actualSiteId: z.union([z.literal(""), z.string().uuid()]),
  enteredAt: z.string().optional(),
  exitedAt: z.string().optional(),
  // Trimmed first: a whitespace-only box coerces to 0 and would log a 0 m dive.
  maxDepthMeters: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    z.union([z.literal(""), z.coerce.number().finite().min(0)]),
  ),
  depthUnit: z.enum(["meters", "feet"]),
  visibility: z.string().trim().max(120).optional(),
  current: z.string().trim().max(120).optional(),
  // Bounded here, believed nowhere: `upsertExecutedDive` checks it against the
  // catalog *and* against the site's own field guide, since a constraint that
  // lives in a `<select>` is a suggestion.
  observedSpeciesSlug: z.union([z.literal(""), z.string().trim().max(80)]).optional(),
  observedSpeciesEntries: z
    .array(z.object({ slug: z.string().max(80).nullable(), name: z.string().max(80).nullable() }))
    .max(30)
    .optional(),
  // Bounded here and refused again in the write: a note with no reason above it
  // is `upsertExecutedDive`'s own refusal, because the pairing is a domain rule
  // and a `<select>` beside a `<textarea>` is a suggestion.
  planChangeReason: z.union([z.literal(""), z.enum(PLAN_CHANGE_REASONS)]).optional(),
  planChangeNote: z.string().trim().max(PLAN_CHANGE_NOTE_MAX).optional(),
});

/**
 * What the dive log form is told when its entry does not land.
 *
 * Every path out of the action used to be a bare `return`, on a safety surface,
 * at the rail: a divemaster who typed a transposed entry and exit time saved
 * nothing, was told nothing, and watched the form come back holding the last
 * saved row. The likeliest reading of that is "it saved" — and what is written
 * here is what `buildIncidentExport` later seals into a document an
 * investigator or a treating physician reads.
 */
export type ExecutedDiveResult =
  | { status: "ok" }
  | { status: "error"; reason: ExecutedDiveRefusal | "invalid" | "invalid_time" | "wrong_dive" };

/**
 * *Got it* — this staffer has read the catch-up strip.
 *
 * The whole act, and deliberately nothing more: it takes no form data, returns
 * nothing, and redirects nowhere. The strip is above the instrument on a
 * safety surface, so the outcome of dismissing it is that it stops being there;
 * a toast confirming that would be a second thing to read on the busiest screen
 * in the app.
 *
 * `markTripCaughtUp` re-proves the departure against the signed-in shop before
 * it writes, and the mark is keyed to the session's person rather than
 * anything the client sent — a tap can only ever move the tapper's own mark.
 */
export const markTripCaughtUpAction = defineAnswer({
  gate: "staff",
  bound: manifestTrip,
  async run(ctx, _input, { tripId }): Promise<void> {
    await markTripCaughtUp(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      personId: ctx.personId,
      now: nowDate(),
    });
    ctx.revalidate(manifestPath(ctx, tripId));
  },
});

const invalidDive = (): ExecutedDiveResult => ({ status: "error", reason: "invalid" });

/** Record what actually happened after a dive, including an honest unknown. */
export const saveExecutedDiveAction = defineAnswer({
  gate: "staff",
  bound: manifestCheckpoint,
  takes: "state",
  async run(ctx, _input, { tripId, checkpoint }): Promise<ExecutedDiveResult> {
    // Each species chip posts one JSON entry, so this form is read off the
    // posted entries rather than a field schema.
    const formData = ctx.form;
    const fields = Object.fromEntries(formData);
    const rawSpecies = formData.getAll("observedSpeciesEntries");
    let entries: unknown;
    try {
      entries = rawSpecies.length ? rawSpecies.map((entry) => JSON.parse(String(entry))) : [];
    } catch {
      return invalidDive();
    }
    const parsed = executedDiveSchema.safeParse({ ...fields, observedSpeciesEntries: entries });
    if (!parsed.success) return invalidDive();
    const checkpointDive = /^after_dive_(\d+)$/.exec(checkpoint)?.[1];
    if (!checkpointDive || Number(checkpointDive) !== parsed.data.diveNumber) {
      return { status: "error", reason: "wrong_dive" };
    }
    const shop = await getShopById(ctx.db, ctx.shopId);
    if (!shop) return invalidDive();
    const dateOrNull = (value: string | undefined) => {
      if (!value) return null;
      const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(value);
      if (!match) return null;
      const wall = parseWallTime(match[1], match[2]);
      return wall ? wallTimeToUtc(wall, shop.timezone) : null;
    };
    const enteredAt = dateOrNull(parsed.data.enteredAt);
    const exitedAt = dateOrNull(parsed.data.exitedAt);
    if (parsed.data.enteredAt && !enteredAt) return { status: "error", reason: "invalid_time" };
    if (parsed.data.exitedAt && !exitedAt) return { status: "error", reason: "invalid_time" };
    const notRecorded = formData.getAll("notRecorded").map(String);
    const maxDepthMeters =
      notRecorded.includes("depth") || parsed.data.maxDepthMeters === ""
        ? null
        : depthToMeters(parsed.data.maxDepthMeters, parsed.data.depthUnit);
    if (maxDepthMeters !== null && maxDepthMeters > MAX_ENTERED_DEPTH_METERS) {
      return { status: "error", reason: "depth_out_of_range" };
    }
    const saved = await upsertExecutedDive(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      diveNumber: parsed.data.diveNumber,
      actualSiteId: parsed.data.actualSiteId || null,
      enteredAt,
      exitedAt,
      maxDepthMeters,
      observedConditions: {
        visibility: parsed.data.visibility || null,
        current: parsed.data.current || null,
      },
      notRecorded,
      observedSpeciesSlug:
        parsed.data.observedSpeciesSlug ||
        parsed.data.observedSpeciesEntries?.find((entry) => entry.slug)?.slug ||
        null,
      observedSpeciesEntries: parsed.data.observedSpeciesEntries,
      // A form that drew no species picker keeps the one logged before. Read off
      // the form, not the switch: a form loaded with sightings on saves the
      // species the crew picked even if the switch went off before Save.
      keepObservedSpecies: !formShowedSpecies(formData),
      planChangeReason: parsed.data.planChangeReason || null,
      planChangeNote: parsed.data.planChangeNote || null,
      recordedByPersonId: ctx.personId,
    });
    if (!saved.ok) return { status: "error", reason: saved.reason };
    ctx.revalidate(manifestPath(ctx, tripId));
    return { status: "ok" };
  },
});

/**
 * A species chip, tapped or taken back — the Seen group's two acts.
 *
 * The slug is bounded here and **believed nowhere**: `recordTripSighting`
 * checks catalog selections against `MARINE_LIFE_CATALOG`. Custom words are
 * bounded separately and stored as display text, never as a catalog entry.
 */
const sightingSchema = z.object({ speciesSlug: z.string().trim().min(1).max(80) });
const recordSightingSchema = z
  .object({
    speciesSlug: z.string().trim().min(1).max(80).optional(),
    customName: z.string().trim().min(1).max(300).optional(),
  })
  .refine((value) => Boolean(value.speciesSlug) !== Boolean(value.customName));

/**
 * What a tap is told when it does not land.
 *
 * One error, not a taxonomy. Every refusal `recordTripSighting` can return —
 * an unknown species, a departure or site that is not this shop's, a recorder
 * the shop does not have — is either impossible from this surface or a bug, and
 * none of them is a thing a crew member on a moving deck can act on
 * differently. What they need to know is that the tap did not count.
 */
/**
 * `switched_off` is its own answer, not an error: the shop turned sightings off
 * while this manifest was open, which is no lost connection, so the group
 * refreshes and goes rather than asking for another tap.
 */
export type SightingResult = { status: "ok" } | { status: "error" } | { status: "switched_off" };

/** One tap on a chip: the first writes the row, every later one adds to it. */
export const recordSightingAction = defineAnswer({
  gate: "staff",
  bound: manifestSighting,
  takes: "state",
  input: recordSightingSchema,
  invalid: (): SightingResult => ({ status: "error" }),
  async run(ctx, input, { tripId, diveSiteId }): Promise<SightingResult> {
    // Sightings switched off: the Seen group is gone, so a tap is a hand-built post.
    if (!(await shopHasFeatureOn(ctx.db, ctx.shopId, "sightings"))) {
      return { status: "switched_off" };
    }
    const saved = await recordTripSighting(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      diveSiteId,
      ...input,
      recordedByPersonId: ctx.personId,
    });
    if (!saved.ok) return { status: "error" };
    ctx.revalidate(manifestPath(ctx, tripId));
    return { status: "ok" };
  },
});

/** A mis-tap, taken back. Soft, so the shop keeps the history. */
export const deleteSightingAction = defineAnswer({
  gate: "staff",
  bound: manifestSighting,
  takes: "state",
  input: sightingSchema,
  invalid: (): SightingResult => ({ status: "error" }),
  async run(ctx, { speciesSlug }, { tripId, diveSiteId }): Promise<SightingResult> {
    if (!(await shopHasFeatureOn(ctx.db, ctx.shopId, "sightings"))) {
      return { status: "switched_off" };
    }
    const removed = await deleteTripSighting(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      diveSiteId,
      speciesSlug,
      deletedByPersonId: ctx.personId,
    });
    if (!removed) return { status: "error" };
    ctx.revalidate(manifestPath(ctx, tripId));
    return { status: "ok" };
  },
});

const privateNoteSchema = z.object({
  bookingId: single(z.string().uuid()),
  note: single(z.string().trim().min(1).max(1_000)),
});

// The crew subject is a `people.id`, never a booking. The server re-proves the
// person is assigned to *this* trip before writing anything (`recordCrewRollCall`).

/**
 * A team member as the form carries one: `diver:<bookingId>` or
 * `crew:<personId>`. One token per checkbox and per select option, so a form
 * that mixes divers and crew stays a flat list of values rather than two
 * parallel fields a caller could pair up wrongly.
 *
 * Every rule about a member (same trip, active seat, assigned crew, not
 * already teamed) is re-proved server-side in `src/db/boarding/buddy-teams.ts`; this
 * only checks the shape.
 */
//
// The id half is a **real UUID**, and it is normalised to lower case before it
// leaves this file. The first cut of this matched `[0-9a-fA-F-]{36}`, which is
// neither: `------------------------------------` satisfied it and reached
// Postgres as an invalid uuid literal (an unhandled 500 rather than one of the
// nine designed refusals), and an **upper-cased** copy of a real id satisfied
// it *and* matched the row — Postgres compares uuids canonically — while the
// name lookup keyed on the caller's spelling missed. The result was an
// `ok: true` that wrote `[null, null]` into the append-only safety trail and
// left this departure's incident export throwing forever, from any staff
// account, by editing a checkbox value in devtools. `src/db/boarding/buddy-teams.ts`
// now resolves names off the returned row rather than the caller's string, so
// this is the outer of two layers, not the only one.
const memberTokenSchema = z
  .string()
  .regex(new RegExp(`^(?:diver|crew):${UUID_SOURCE}$`, "i"), "member token");

function parseMemberToken(token: string): BuddyTeamMemberInput {
  const [kind, id] = token.split(":");
  const normalised = (id ?? "").toLowerCase();
  return kind === "diver"
    ? { kind: "diver", bookingId: normalised }
    : { kind: "crew", personId: normalised };
}

const formTeamSchema = z.object({
  members: allValues().pipe(z.array(memberTokenSchema).min(2).max(40)),
});
const teamMemberSchema = z.object({
  teamId: single(z.string().uuid()),
  member: single(memberTokenSchema),
});
const teamSchema = z.object({ teamId: single(z.string().uuid()) });

/**
 * The one place a team refusal turns into a query param. Two refusals a
 * staffer can act on get their own words, plus the size rule; the rest
 * (tenancy, cancelled trip, non-roster booking, a team that vanished under
 * them) collapse into one — they mean the form was stale or forged, not that a
 * different pick would have worked.
 *
 * **Module scope, deliberately.** A `"use server"` closure serializes the scope
 * it captures, so a helper declared beside the actions inside the page
 * component is a function in that scope — and every action that calls it fails
 * with "Functions cannot be passed directly to Client Components" the moment a
 * form posts. It renders fine on first load and dies on the round trip, which
 * is about the least helpful way a mistake can present itself. (That constraint
 * is also what makes this whole file safe: these actions never referenced
 * anything from the render but plain strings and numbers.)
 */
/**
 * What a team refusal is called in `?buddyError=`, which the manifest page
 * resolves to a sentence.
 *
 * Keyed by the domain union rather than taking a `string`, which is what this
 * was: an `if` ladder over four spellings with a `return "generic"` at the end,
 * so a tenth refusal silently became "generic" and nobody found out. The five
 * that genuinely share the generic message say so by name here — the manifest
 * page has one sentence for "that didn't work", and these are the cases where
 * it is the honest one.
 */
const BUDDY_ERROR_CODE: Record<BuddyTeamRefusal, string> = {
  duplicate_member: "duplicate",
  already_teamed: "teamed",
  too_few_members: "few",
  staff_not_found: "generic",
  trip_unavailable: "generic",
  booking_unavailable: "generic",
  crew_unavailable: "generic",
  team_not_found: "generic",
  not_a_member: "generic",
  busy: "busy",
  not_a_diver: "not-diver",
};

function buddyErrorCode(reason: BuddyTeamRefusal): string {
  return BUDDY_ERROR_CODE[reason];
}

/** A roll-call tap that did not stick, for any reason the crew cannot act on. */
const rollCallError = (): RollCallResult => ({ ok: false, reason: "error" });

/** The write threw, so nobody knows whether it landed: the phone keeps the tap and sends it again. */
const rollCallUnanswered = (): RollCallResult => ({ ok: false, reason: "unanswered" });

/** Read after the tap committed, for `offlineEventInCopy`; without it the tap still stands. */
async function revisionAfterTap(
  ctx: ActionContext,
  tripId: string,
): Promise<{ snapshotRevision?: number }> {
  try {
    const latest = await latestOfflineManifestSnapshotRevisions(ctx.db, ctx.shopId, [tripId]);
    return { snapshotRevision: latest[tripId] };
  } catch {
    return {};
  }
}

export const rollCallAction = defineAnswer({
  gate: "staff",
  bound: manifestCheckpoint,
  takes: "state",
  input: rollCallSchema,
  invalid: rollCallError,
  async run(ctx, data, { tripId, checkpoint }): Promise<RollCallResult> {
    const occurredAt = data.observedAt ? new Date(data.observedAt) : nowDate();
    let receipt: { eventId: string; observedAt?: string; status: typeof data.status };
    try {
      const outcome = await recordRollCall(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        bookingId: data.bookingId,
        liveRecountProof: data.liveRecountProof,
        recordedByPersonId: ctx.personId,
        status: data.status,
        physicalPresenceOnly: data.physicalPresenceOnly,
        occurredAt,
        note: data.note,
        retractsEventId: data.retractsEventId,
        retractsClientEventId: data.retractsClientEventId,
        clientEventId: data.clientEventId,
        observedEvidenceIds: data.observedEvidenceIds,
        meetingDay: data.meetingDay,
        reconcilesEvidence: data.reconcilesEvidence,
        // Re-proved against this trip's own `plannedDives` inside the write's
        // transaction (`invalid_checkpoint`).
        checkpoint,
      });
      if (!outcome.ok) {
        if (outcome.reason === "not_ready") {
          await trackEvent({ name: "roll_call_blocked", checkpoint });
          return { ok: false, reason: "not_ready" };
        }
        if (outcome.reason === "boat_full") return { ok: false, reason: "boat_full" };
        return supersededOr(manifestPath(ctx, tripId), outcome.reason);
      }
      receipt = {
        eventId: outcome.eventId,
        status: data.status,
        ...(!outcome.duplicate ? { observedAt: occurredAt.toISOString() } : {}),
      };
    } catch {
      return rollCallUnanswered();
    }
    // Settle the card in place instead of a full-page redirect per tap.
    ctx.revalidate(manifestPath(ctx, tripId));
    return { ok: true, ...receipt, ...(await revisionAfterTap(ctx, tripId)) };
  },
});

const preDepartureCheckSchema = z.object({
  checklistItemId: single(z.string().uuid()),
  status: single(z.enum(["checked", "cleared"])),
});

/** The one refusal a staffer can act on; everything else reads as "try again". */
export type PreDepartureCheckResult = { ok: true } | { ok: false; reason: "error" } | null;

const tryAgain = (): { ok: false; reason: "error" } => ({ ok: false, reason: "error" });

/**
 * Record one tap against one pre-departure checklist item (ADR
 * 20260824-pre-departure-safety-check). Checkpoint-independent — unlike
 * `rollCallAction`, this takes the trip-only binding, because the check
 * happens once before the boat leaves, not once per dive.
 */
export const preDepartureCheckAction = defineAnswer({
  gate: "staff",
  bound: manifestTrip,
  takes: "state",
  input: preDepartureCheckSchema,
  invalid: (): PreDepartureCheckResult => tryAgain(),
  async run(ctx, input, { tripId }): Promise<PreDepartureCheckResult> {
    try {
      const outcome = await recordPreDepartureCheck(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        checklistItemId: input.checklistItemId,
        recordedByPersonId: ctx.personId,
        status: input.status,
      });
      if (!outcome.ok) return tryAgain();
    } catch {
      return tryAgain();
    }
    ctx.revalidate(manifestPath(ctx, tripId));
    return { ok: true };
  },
});

const noteSnagSchema = z.object({
  checklistItemId: single(z.string().uuid()),
  note: single(z.string().trim().min(1).max(SNAG_NOTE_MAX)),
});

/**
 * A snag's answer: saved, a note the crew can fix (empty or too long), or
 * "try again" for everything the crew at the rail cannot act on.
 */
export type SnagResult = { ok: true } | { ok: false; reason: "error" | "note_invalid" } | null;

/**
 * **Note a problem** against one checklist line:
 * written on this departure's boat for its next crew to read. Informs, never
 * gates, like the tap beside it.
 */
export const noteSnagAction = defineAnswer({
  gate: "staff",
  bound: manifestTrip,
  takes: "state",
  input: noteSnagSchema,
  invalid: (): SnagResult => ({ ok: false, reason: "note_invalid" }),
  async run(ctx, input, { tripId }): Promise<SnagResult> {
    try {
      const outcome = await noteSnag(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        checklistItemId: input.checklistItemId,
        personId: ctx.personId,
        note: input.note,
      });
      if (!outcome.ok) {
        return { ok: false, reason: outcome.reason === "note_invalid" ? "note_invalid" : "error" };
      }
    } catch {
      return tryAgain();
    }
    ctx.revalidate(manifestPath(ctx, tripId));
    return { ok: true };
  },
});

const answerSnagSchema = z.object({
  snagId: single(z.string().uuid()),
  answer: single(z.enum(["fixed", "still_there"])),
});

/** The next crew's **Fixed** or **Still there** on a snag this boat carries. */
export const answerSnagAction = defineAnswer({
  gate: "staff",
  bound: manifestTrip,
  takes: "state",
  input: answerSnagSchema,
  invalid: (): SnagResult => tryAgain(),
  async run(ctx, input, { tripId }): Promise<SnagResult> {
    try {
      const outcome = await answerSnag(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        snagId: input.snagId,
        personId: ctx.personId,
        answer: input.answer,
      });
      if (!outcome.ok) return tryAgain();
    } catch {
      return tryAgain();
    }
    ctx.revalidate(manifestPath(ctx, tripId));
    return { ok: true };
  },
});

/**
 * **The crew says where the boat is** — ADR 20260904-reef-all-the-way-down,
 * decision 2, Budget rule 4.
 *
 * Checkpoint-independent on purpose: a stage is about the boat, not about a
 * roll-call checkpoint, so it neither opens nor closes one. Every non-ok
 * outcome returns the one refusal a crew member at the rail can act on — tap
 * again — because the two the writer distinguishes (their role went away,
 * the departure went away) are both "this did not save" to the person
 * holding the phone.
 */
/**
 * A stage tap's answer. `rollCallOpen`: "Heading in" or "Home" was recorded
 * while the last after-dive roll call still has somebody unmarked (batch 6,
 * item 4) — the strip says so and offers the roll call. Never a refusal.
 */
export type TripStageResult =
  | { ok: true; rollCallOpen: boolean }
  | { ok: false; reason: "error" }
  | null;

export const setTripStageAction = defineAnswer({
  gate: "staff",
  bound: manifestTrip,
  takes: "state",
  input: z.object({ stage: single(z.enum(TRIP_STAGES)) }),
  invalid: (): TripStageResult => tryAgain(),
  async run(ctx, { stage }, { tripId }): Promise<TripStageResult> {
    let rollCallOpen = false;
    try {
      const outcome = await recordTripStage(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        stage,
        recordedByPersonId: ctx.personId,
      });
      if (!outcome.ok) return tryAgain();
      rollCallOpen = outcome.rollCallOpen !== null;
    } catch {
      return tryAgain();
    }
    ctx.revalidate(manifestPath(ctx, tripId));
    return { ok: true, rollCallOpen };
  },
});

/**
 * Add the same booking-scoped private note used by the Guests roster. This is
 * intentionally independent of roll-call state: a staffer can record context
 * for a diver before anybody has been marked boarded, and the note lands in
 * the existing audited `internal_notes` history immediately.
 */
export const addManifestPrivateNoteAction = defineAnswer({
  gate: "staff",
  bound: manifestTrip,
  input: privateNoteSchema,
  invalid: () => undefined,
  async run(ctx, input, { tripId }): Promise<void> {
    const saved = await addInternalNote(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      bookingId: input.bookingId,
      actorPersonId: ctx.personId,
      body: input.note,
    });
    if (saved) ctx.revalidate(manifestPath(ctx, tripId));
  },
});

/**
 * Record one crew member's own result at this checkpoint (DOM-H1, ADR
 * 20260803-per-person-crew-roll-call). Same control, same refusal handling,
 * and the same append-only write a diver gets — the subject is a `people.id`
 * instead of a booking, and readiness never applies to crew.
 */
export const crewRollCallAction = defineAnswer({
  gate: "staff",
  bound: manifestCheckpoint,
  takes: "state",
  input: crewRollCallSchema,
  invalid: rollCallError,
  async run(ctx, data, { tripId, checkpoint }): Promise<RollCallResult> {
    const occurredAt = data.observedAt ? new Date(data.observedAt) : nowDate();
    let receipt: { eventId: string; observedAt?: string; status: typeof data.status };
    try {
      const outcome = await recordCrewRollCall(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        personId: data.personId,
        liveRecountProof: data.liveRecountProof,
        recordedByPersonId: ctx.personId,
        status: data.status,
        occurredAt,
        note: data.note,
        retractsEventId: data.retractsEventId,
        retractsClientEventId: data.retractsClientEventId,
        clientEventId: data.clientEventId,
        observedEvidenceIds: data.observedEvidenceIds,
        meetingDay: data.meetingDay,
        reconcilesEvidence: data.reconcilesEvidence,
        // Same re-proof the diver write runs: the checkpoint is checked against
        // the trip row inside the transaction, never against anything posted.
        checkpoint,
      });
      // Every other refusal reads the same on the boat: the tap did not stick.
      // The distinctions (`crew_not_assigned`, `trip_unavailable`) are
      // server-side codes, not something to explain to someone with wet hands.
      if (!outcome.ok) return supersededOr(manifestPath(ctx, tripId), outcome.reason);
      receipt = {
        eventId: outcome.eventId,
        status: data.status,
        ...(!outcome.duplicate ? { observedAt: occurredAt.toISOString() } : {}),
      };
    } catch {
      return rollCallUnanswered();
    }
    ctx.revalidate(manifestPath(ctx, tripId));
    return { ok: true, ...receipt, ...(await revisionAfterTap(ctx, tripId)) };
  },
});

/** A buddy-team act's refusal: back where it was made, with the worded reason. */
function buddyRefusal(ctx: ActionContext, bound: ManifestActionContext, code: string) {
  return land(`${manifestBack(ctx, bound)}&buddyError=${code}`);
}

/** A buddy-team act that stood: back where it was made, the manifest refreshed. */
function buddyDone(ctx: ActionContext, bound: ManifestActionContext) {
  return land(manifestBack(ctx, bound), undefined, { also: [manifestPath(ctx, bound.tripId)] });
}

/**
 * Form a buddy team from two or more people (ADR 20260804-buddy-teams). A
 * plain form post rather than an optimistic control: pairing is a deliberate
 * desk/dock act, not a mid-roll-call tap, so it settles only once the server
 * has written every member row and the trail entry behind them. Every
 * refusal re-lands on this checkpoint with a worded reason.
 */
export const formBuddyTeamAction = defineAction({
  gate: "staff",
  bound: manifestCheckpoint,
  input: formTeamSchema,
  // Fewer than two ticked is the one shape error a staffer can act on, so it
  // gets the size wording rather than the generic one.
  invalid: (ctx, _refused, bound) => buddyRefusal(ctx, bound, "few"),
  async run(ctx, { members }, bound) {
    const outcome = await formBuddyTeam(ctx.db, {
      shopId: ctx.shopId,
      tripId: bound.tripId,
      members: members.map(parseMemberToken),
      recordedByPersonId: ctx.personId,
    });
    if (!outcome.ok) return buddyRefusal(ctx, bound, buddyErrorCode(outcome.reason));
    return buddyDone(ctx, bound);
  },
});

/**
 * **"Team up each party"**: one team per party of
 * two or three divers not yet on a team, each through `formBuddyTeam`, and a
 * party nobody has said is adult only when its box was ticked. The panel comes
 * back open with the teams on it to check.
 */
export const teamUpPartiesAction = defineAction({
  gate: "staff",
  bound: manifestCheckpoint,
  input: z.object({ adultParty: allValues() }),
  async run(ctx, { adultParty }, bound) {
    // Each ticked "18 or over" box names one party's exact seats; `formPartyTeams` matches them
    // against its own plan, so a key naming anything else teams nothing.
    const confirmedAdultParties = adultParty
      .flatMap((value) => (typeof value === "string" && value.length <= 4_000 ? [value] : []))
      .slice(0, 200);
    const formed = await formPartyTeams(ctx.db, {
      shopId: ctx.shopId,
      tripId: bound.tripId,
      recordedByPersonId: ctx.personId,
      confirmedAdultParties,
    });
    if (formed === "busy") return buddyRefusal(ctx, bound, "busy");
    // A tap that teamed nobody while a party waited on its tick says so.
    const awaiting =
      formed === 0
        ? (await planPartyTeams(ctx.db, ctx.shopId, bound.tripId)).ageUnconfirmed.length
        : 0;
    const refusal = teamUpRefusal(formed, awaiting);
    if (refusal) return buddyRefusal(ctx, bound, refusal);
    return buddyDone(ctx, bound);
  },
});

/** Add one more person to a team that already stands. */
export const addBuddyTeamMemberAction = defineAction({
  gate: "staff",
  bound: manifestCheckpoint,
  input: teamMemberSchema,
  invalid: (ctx, _refused, bound) => buddyRefusal(ctx, bound, "generic"),
  async run(ctx, { teamId, member }, bound) {
    const outcome = await addBuddyTeamMember(ctx.db, {
      shopId: ctx.shopId,
      tripId: bound.tripId,
      teamId,
      member: parseMemberToken(member),
      recordedByPersonId: ctx.personId,
    });
    if (!outcome.ok) return buddyRefusal(ctx, bound, buddyErrorCode(outcome.reason));
    return buddyDone(ctx, bound);
  },
});

/**
 * Drop one person from a team that keeps standing. The server refuses a
 * removal that would leave fewer than two, which is why this control only
 * appears on teams of three or more — dissolving is its own act, with its
 * own entry on the trail.
 */
export const removeBuddyTeamMemberAction = defineAction({
  gate: "staff",
  bound: manifestCheckpoint,
  input: teamMemberSchema,
  invalid: (ctx, _refused, bound) => buddyRefusal(ctx, bound, "generic"),
  async run(ctx, { teamId, member }, bound) {
    const outcome = await removeBuddyTeamMember(ctx.db, {
      shopId: ctx.shopId,
      tripId: bound.tripId,
      teamId,
      member: parseMemberToken(member),
      recordedByPersonId: ctx.personId,
    });
    if (!outcome.ok) return buddyRefusal(ctx, bound, buddyErrorCode(outcome.reason));
    return buddyDone(ctx, bound);
  },
});

/** Dissolve a team — the explicit act re-forming always goes through. */
export const dissolveBuddyTeamAction = defineAction({
  gate: "staff",
  bound: manifestCheckpoint,
  input: teamSchema,
  invalid: (ctx, _refused, bound) => buddyRefusal(ctx, bound, "generic"),
  async run(ctx, { teamId }, bound) {
    const outcome = await dissolveBuddyTeam(ctx.db, {
      shopId: ctx.shopId,
      tripId: bound.tripId,
      teamId,
      recordedByPersonId: ctx.personId,
    });
    if (!outcome.ok) return buddyRefusal(ctx, bound, "generic");
    return buddyDone(ctx, bound);
  },
});
