import { z } from "zod";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { BuddySurface } from "./buddy-landing";

/*
 * What the manifest's actions are bound to. One named object, so two ids of
 * the same shape cannot be swapped at a positional call site. It arrives from
 * the browser like a form does: a departure id that is not a uuid names
 * nothing (a 404), and every write re-proves the departure, the checkpoint and
 * the subject against the session's shop. The shop is the session's, never
 * bound.
 */

/** The departure, for an act that is about the boat rather than a checkpoint. */
export const manifestTrip = z.object({ tripId: z.uuid() });

/**
 * The departure and the checkpoint the staffer was working, and the trip
 * phase a buddy-team act was made from.
 */
export const manifestCheckpoint = manifestTrip.extend({
  checkpoint: z.custom<RollCallCheckpoint>((value) => typeof value === "string"),
  buddySurface: z
    .custom<BuddySurface>((value) => value === "ready" || value === "checkin")
    .optional(),
});

/**
 * The dive site a Seen group's taps attach to rides in the binding rather
 * than the form: one dive's site, re-proved against the shop inside the write.
 */
export const manifestSighting = manifestCheckpoint.extend({ diveSiteId: z.string() });

export type ManifestTripContext = z.input<typeof manifestTrip>;
export type ManifestActionContext = z.input<typeof manifestCheckpoint>;
export type SightingActionContext = z.input<typeof manifestSighting>;
