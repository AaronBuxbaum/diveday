"use server";

import { z } from "zod";
import { dismissOrientation } from "@/db/accounts/user-accounts";
import { acknowledgeCrewAway } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { fitAdjustedReturnTeaching } from "@/db/gear/gear";
import { confirmRentalFitSize } from "@/db/gear/rental-fit";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import {
  addCrewRecapPhoto,
  canAddCrewRecapPhoto,
  deleteCrewRecapPhoto,
  deleteRecapPhoto,
  hasSentTripRecap,
  pauseTripRecapAutoSend,
  sendTripRecaps,
  setTripRecapShoutout,
  unpauseTripRecapAutoSend,
} from "@/features/after-the-dive/recap";
import {
  assignHelpRequestHelper,
  completeHelpRequest,
  undoHelpRequestCompletion,
} from "@/features/messages/help-requests";
import { parseForm } from "@/features/platform/form-parse";
import {
  type ActionContext,
  defineAction,
  defineAnswer,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import { marineLifeNamesIn } from "@/i18n/marine-life-labels";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { deleteStoredImage, storeRecapImage } from "@/lib/platform/storage";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * **The shop home's evening acts** (ADR 20260827-clearwater-surface-language,
 * decision 4; H-20260827-close-out-remain-own).
 *
 * The evening is a state the home's spine settles into, not a second surface,
 * so its acts live in the sibling `actions.ts` AGENTS.md asks of a large page
 * rather than on a 700-line component.
 *
 * They are module-level rather than closures because a settled station binds
 * the recap acts. None of them takes a shop from its caller — every one
 * resolves the tenant from the session, which is what makes them safe to bind
 * anywhere. A bound id is a claim (`.bind` arguments are not encrypted), so
 * every id is shape-checked with `uuidParam` before it reaches a query: a
 * crafted one gets the same refusal as a missing one, not a Postgres cast
 * error (security review of layer C2).
 */

/** The evening acts' forms, read through one parser. */
const recapNoteForm = z.object({ recapShoutout: z.string().default("") });
const photoForm = z.object({ photoId: z.string().default("") });
const crewPhotoForm = z.object({ crewPhoto: z.instanceof(File).refine((file) => file.size > 0) });
const recapPauseForm = z.object({
  tripId: z.string().default(""),
  paused: z.string().optional(),
});

/** Where every act below lands: the home, which is now the evening's own page. */
function shopHome(ctx: ActionContext) {
  return { staff: ctx.session, home: ctx.path() };
}

export type HelpRequestIntent = "assign" | "complete" | "undo";

export type HelpRequestActionResult =
  | {
      ok: true;
      requestId: string;
      /** `reopened`: an undo whose helper no longer serves the departure sent it back to the desk. */
      effect: "assigned" | "completed" | "undone" | "reopened";
      helperPersonId: string;
      revision: number;
    }
  | {
      ok: false;
      requestId: string;
      /** Null when the form was malformed. A refused undo has no row to show it, so the provider does. */
      intent: HelpRequestIntent | null;
      reason: "invalid" | "stale" | "helper" | "error";
    };

function helpRequestIntent(value: string): HelpRequestIntent | null {
  return value === "assign" || value === "complete" || value === "undo" ? value : null;
}

/** Save one desk-confirmed handoff, completion, or race-safe undo in place. */
export const helpRequestAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx): Promise<HelpRequestActionResult> => {
    const formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    const requestId = String(formData.get("requestId") ?? "");
    const helperPersonId = String(formData.get("helperPersonId") ?? "");
    const intent = helpRequestIntent(String(formData.get("intent") ?? ""));
    const revisionValue = String(formData.get("expectedRevision") ?? "");
    const expectedRevision = Number(revisionValue);
    if (
      !/^(0|[1-9][0-9]*)$/.test(revisionValue) ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision > 2_147_483_647 ||
      !uuidParam(requestId) ||
      !uuidParam(helperPersonId) ||
      !intent
    ) {
      return { ok: false, requestId, intent, reason: "invalid" };
    }
    const expectedStatusValue = String(formData.get("expectedStatus"));
    const expectedStatus =
      expectedStatusValue === "acknowledged"
        ? "acknowledged"
        : expectedStatusValue === "requested"
          ? "requested"
          : null;
    if (intent === "assign" && !expectedStatus) {
      return { ok: false, requestId, intent, reason: "invalid" };
    }
    const db = ctx.db;
    const input = {
      shopId: staff.user.shopId,
      requestId,
      actorPersonId: staff.user.personId,
      expectedHelperPersonId: helperPersonId,
      expectedRevision,
    };
    const result =
      intent === "assign"
        ? await assignHelpRequestHelper(db, {
            shopId: staff.user.shopId,
            requestId,
            helperPersonId,
            actorPersonId: staff.user.personId,
            expectedStatus: expectedStatus ?? "requested",
            expectedRevision,
          })
        : intent === "complete"
          ? await completeHelpRequest(db, input)
          : await undoHelpRequestCompletion(db, input);
    if (!result.ok) {
      return {
        ok: false,
        requestId,
        intent,
        reason:
          result.reason === "invalid_helper"
            ? "helper"
            : result.reason === "invalid_transition"
              ? "stale"
              : "error",
      };
    }
    ctx.revalidate(home);
    return {
      ok: true,
      requestId,
      effect:
        intent === "assign"
          ? "assigned"
          : intent === "complete"
            ? "completed"
            : result.request.status === "requested"
              ? "reopened"
              : "undone",
      helperPersonId: result.request.helperPersonId ?? helperPersonId,
      revision: result.request.revision,
    };
  },
});

/**
 * Save one departure's post-trip recap note, from its own station. Every staff
 * role may write one: whoever came back with the boat is who remembers the
 * dive. `?noted=<tripId>` is what
 * re-opens that station's editor with its confirmation after the redirect — a
 * page-level banner would answer a question asked six stations down.
 */
export const saveRecapNoteAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, tripId) => {
    const formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(tripId)) return land(home, "invalid");
    const actionDb = ctx.db;
    if (await hasSentTripRecap(actionDb, staff.user.shopId, tripId)) {
      return land(home, "recap-locked", { extra: { noted: tripId } });
    }
    const parsed = parseForm(recapNoteForm, formData);
    if (!parsed.ok) return land(home, "invalid", { extra: { noted: tripId } });
    const note = parsed.data.recapShoutout.slice(0, 400);
    await setTripRecapShoutout(actionDb, staff.user.shopId, tripId, note);
    return land(`${home}?noted=${encodeURIComponent(tripId)}`, undefined, { also: [home] });
  },
});

export const deleteRecapPhotoAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, tripId) => {
    const formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(tripId)) return land(home);
    const parsed = parseForm(photoForm, formData);
    if (!parsed.ok || !parsed.data.photoId) return land(home);
    const { photoId } = parsed.data;
    const db = ctx.db;
    if (await hasSentTripRecap(db, staff.user.shopId, tripId)) return land(home);
    const result = await deleteRecapPhoto(db, staff.user.shopId, photoId);
    if (result.deleted) {
      await queueAndAttemptMediaDeletion(db, {
        shopId: staff.user.shopId,
        personId: result.personId,
        kind: "recap_photo",
        url: result.imageUrl,
      });
    }
    return land(home, "recap-photo-removed", { extra: { noted: tripId } });
  },
});

/** Store a staff image on the departure and share it with every diver recap. */
export const uploadCrewRecapPhotoAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, tripId) => {
    const formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(tripId)) return land(home, "invalid");
    const db = ctx.db;
    if (await hasSentTripRecap(db, staff.user.shopId, tripId)) {
      return land(home, "recap-locked", { extra: { noted: tripId } });
    }
    const parsed = parseForm(crewPhotoForm, formData);
    if (!parsed.ok) {
      return land(home, "crew-photo-failed", { extra: { noted: tripId } });
    }
    const file = parsed.data.crewPhoto;
    const eligibility = await canAddCrewRecapPhoto(db, {
      shopId: staff.user.shopId,
      tripId,
      uploadedByPersonId: staff.user.personId,
    });
    if (!eligibility.ok) {
      const notice = eligibility.reason === "limit" ? "crew-photo-limit" : "invalid";
      return land(home, reasonNotice(notice), { extra: { noted: tripId } });
    }
    const stored = await storeRecapImage({
      filename: file.name,
      contentType: file.type,
      bytes: await file.arrayBuffer(),
    });
    if (stored.status !== "stored") {
      return land(
        home,
        reasonNotice(
          stored.status === "not_configured" ? "crew-photo-unconfigured" : "crew-photo-failed",
        ),
        { extra: { noted: tripId } },
      );
    }
    const result = await addCrewRecapPhoto(db, {
      shopId: staff.user.shopId,
      tripId,
      uploadedByPersonId: staff.user.personId,
      imageUrl: stored.url,
    });
    if (!result.ok) {
      await deleteStoredImage(stored.url);
      const notice = result.reason === "limit" ? "crew-photo-limit" : "crew-photo-failed";
      return land(home, reasonNotice(notice), { extra: { noted: tripId } });
    }
    return land(home, "crew-photo-added", { extra: { noted: tripId } });
  },
});

export const deleteCrewRecapPhotoAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, tripId) => {
    const formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(tripId)) return land(home);
    const parsed = parseForm(photoForm, formData);
    if (!parsed.ok || !parsed.data.photoId) return land(home);
    const { photoId } = parsed.data;
    const db = ctx.db;
    if (await hasSentTripRecap(db, staff.user.shopId, tripId)) return land(home);
    const result = await deleteCrewRecapPhoto(db, staff.user.shopId, photoId);
    if (result.deleted) {
      await queueAndAttemptMediaDeletion(db, {
        shopId: staff.user.shopId,
        kind: "recap_photo",
        url: result.imageUrl,
      });
    }
    return land(home, "crew-photo-removed", { extra: { noted: tripId } });
  },
});

/**
 * A staff send for one returned departure. Staff can send the recap whenever
 * they want once the departure has ended.
 */
export const sendRecapAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, tripId) => {
    const _formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(tripId)) return land(home, "invalid");
    // A recap is a message to everyone who was aboard; bound how many sends one
    // staff member can fire in an hour, like every other one-tap send.
    const sendAllowed = await checkRateLimit(
      rateLimitKey("staff-send", "recap", staff.user.personId),
      RATE_LIMITS.staffSendByActor,
    );
    if (!sendAllowed.allowed) return land(home, "recap-send-limit");
    const result = await sendTripRecaps(ctx.db, {
      shopId: staff.user.shopId,
      tripId,
      options: { marineLifeNamesIn },
    });
    // Somebody on the boat is still "not back aboard": nothing went out,
    // and the staffer is told why rather than that it failed.
    if (!result.ok && result.reason === "held") {
      return land(home, "recap-held");
    }
    if (!result.ok) return land(home, "invalid");
    return land(
      home,
      reasonNotice(result.summary.failed > 0 ? "recap-send-attention" : "recap-sent"),
    );
  },
});

/**
 * **Keep the size a unit actually went out in** — the evening's one-tap answer, from the leftovers
 * group.
 *
 * Every staff role may answer it, the same rule as closing the day: whoever
 * was at the counter when the swap happened is who knows. That is only true
 * because the tap writes down what a human already decided rather than making
 * a new call — and until a `security-reviewer` pass read this next door to the
 * guardian layer, nothing made it true. The action took the *size* as an
 * argument, so a crew member could post any person id in their shop with any
 * string and rewrite that diver's stated fit, which is the act
 * `canOverrideGearRequest` reserves for owner, manager, instructor and
 * divemaster.
 *
 * So the tap names the reservation and nothing else. `fitAdjustedReturnTeaching`
 * re-proves the desk's own `fit_adjusted` return, shop-scoped, and hands back
 * the person, the kind and the size; a caller who invents an id gets `invalid`
 * and writes nothing.
 */
export const keepRentalFitAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, reservationId) => {
    const _formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(reservationId)) return land(home);
    const db = ctx.db;
    const teaching = await fitAdjustedReturnTeaching(db, {
      shopId: staff.user.shopId,
      reservationId,
    });
    if (!teaching) return land(home, "invalid");
    const result = await confirmRentalFitSize(db, {
      shopId: staff.user.shopId,
      personId: teaching.personId,
      kind: teaching.kind,
      size: teaching.size,
      confirmedByPersonId: staff.user.personId,
    });
    if (result !== "saved") return land(home, reasonNotice(result));
    // No notice on the way back. The row leaving the leftovers group is the
    // answer, and a banner reading "Fit saved." over three of those rows told a
    // staffer who tapped two in a row nothing about which one landed.
    return land(home);
  },
});

/**
 * "Working it anyway" on Today's `crew_away` row: the staffer
 * says an away crew member is working this departure all the same. Any live
 * staffer may, as any may change the crew; the db re-proves the person is on
 * this live departure's crew in the session's shop. No notice: the row
 * leaving Today is the answer.
 */
export const acknowledgeCrewAwayAction = defineAction({
  gate: "staff",
  bound: z.object({ tripId: z.string(), personId: z.string() }),
  run: async (ctx, _input, { tripId, personId }) => {
    const _formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    if (!uuidParam(tripId) || !uuidParam(personId)) return land(home);
    const outcome = await acknowledgeCrewAway(ctx.db, {
      shopId: staff.user.shopId,
      tripId,
      personId,
      actorPersonId: staff.user.personId,
    });
    if (outcome !== "saved") return land(home, "invalid");
    return land(home);
  },
});

export const toggleRecapAutoSendPauseAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    const parsed = parseForm(recapPauseForm, formData);
    if (!parsed.ok || !uuidParam(parsed.data.tripId)) return land(home);
    const { tripId } = parsed.data;
    const paused = parsed.data.paused === "true";
    const db = ctx.db;
    if (paused) {
      await pauseTripRecapAutoSend(db, staff.user.shopId, tripId);
    } else {
      await unpauseTripRecapAutoSend(db, staff.user.shopId, tripId);
    }
    return land(home);
  },
});

/**
 * "Got it" on the first-week orientation: this staffer has read it, so the home
 * stops offering it to them. The person is the session's own, never a field.
 */
export const dismissOrientationAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const _formData = ctx.form;
    const { staff, home } = shopHome(ctx);
    await dismissOrientation(ctx.db, { shopId: ctx.shopId, personId: staff.user.personId });
    return land(home);
  },
});
