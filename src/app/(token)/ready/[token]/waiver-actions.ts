"use server";

import { z } from "zod";
import { openWaiverInThread, threadWaiverKey } from "@/db/waivers/waivers";
import {
  type DoorOpening,
  defineTokenAction,
  defineTokenAnswer,
  go,
  type TokenDoor,
} from "@/features/platform/token-action";
import type { DoctorAnswersState, DoctorFormState } from "../../waivers/[token]/doctor/doctor-core";
import {
  revealDoctorAnswersFor,
  sendDoctorFormFor,
} from "../../waivers/[token]/doctor/doctor-core";
import {
  completeWaiverThrough,
  type SigningDoor,
  saveWaiverDraftThrough,
} from "../../waivers/[token]/signing";
import { base, contextFor } from "./action-helpers";
import { readyWriteDoor } from "./ready-doors";

/**
 * **The release is the thread's Sign step, not a second link**.
 *
 * The diver signs on their own readiness link, at `/ready/<token>/waiver`: the
 * same form the waiver link draws (`waiverSigningForm`), reached by the
 * credential they already hold. No waiver token is handed to them and no
 * cookie carries them back; the readiness link is the whole authority, checked
 * on every act by `contextFor` (per-IP bucket, live capability, a seat that is
 * not cancelled) and `refuseWhileHeld`.
 *
 * Every act resolves the record from that verified capability
 * (`threadWaiverKey`), never from anything the browser sent: the page binds only
 * the readiness token and the release it drew.
 */

const waiverPath = (token: string) => `${base(token)}/waiver`;

/**
 * The seat's own release, through the verified readiness link; a bounce
 * otherwise. `drawnRecordId` is the release the page drew: it grants nothing
 * (the key still comes from the capability), but a signature lands only on
 * the words the diver read. If the seat's release has changed since (a staff
 * resend on new terms, the Sign step tapped in another tab), the page draws
 * the current one again instead.
 */
const threadSigningDoor: TokenDoor<
  z.ZodTuple<[z.ZodString, z.ZodString]>,
  SigningDoor & { token: string }
> = {
  bound: z.tuple([z.string(), z.string()]),
  open: async ([token, drawnRecordId]) => {
    const opening = await readyWriteDoor.open(token);
    if (!opening.ok) return opening;
    const ctx = opening.opened;
    const key = await threadWaiverKey(ctx.db, {
      shopId: ctx.data.shop.id,
      bookingId: ctx.bookingId,
    });
    if (!key) return { ok: false, landing: go(base(token)) };
    if (key.recordId !== drawnRecordId) return { ok: false, landing: go(waiverPath(token)) };
    return { ok: true, opened: { key, path: waiverPath(token), token } };
  },
};

/**
 * **Sign your waiver**, from the thread's Sign step. Keeps the release the seat
 * already has when it can still be signed on the shop's current terms (and the
 * draft typed into it), or starts a fresh one when it has expired, lapsed, or
 * needs a guardian's signature beside the diver's; then opens it on this link.
 */
export const openWaiverFromReady = defineTokenAction({
  door: readyWriteDoor,
  run: async (ctx, _input, _request) => {
    const { token } = ctx;
    const opened = await openWaiverInThread(ctx.db, {
      shopId: ctx.data.shop.id,
      bookingId: ctx.bookingId,
      // The holder and departure this request read: a seat moved since refuses.
      expectedPersonId: ctx.data.person.id,
      expectedTripId: ctx.data.detail.trip.id,
    });
    if (!opened.ok) return go(`${base(token)}?error=waiver`);
    return go(waiverPath(token));
  },
});

export const saveWaiverDraftFromReady = defineTokenAction({
  door: threadSigningDoor,
  run: async (door, _input, { form }) => saveWaiverDraftThrough(door, form),
});

/**
 * Sign, then back to the checklist with the step done. A referred signer lands
 * on the release's receipt instead, which carries the physician instructions
 * and the doctor's page, as the waiver link's receipt does.
 */
export const completeWaiverFromReady = defineTokenAction({
  door: threadSigningDoor,
  run: async (door, _input, { form }) => {
    const { status } = await completeWaiverThrough(door, form);
    if (status === "medical_review") return go(door.path, { revalidate: [door.path] });
    return go(`${base(door.token)}?saved=waiver`, { revalidate: [base(door.token)] });
  },
});

/**
 * The thread's per-IP bucket and capability, then the record from that
 * capability. Always opens: the doctor's page answers a refusal in place.
 */
const threadDoctorDoor: TokenDoor<
  z.ZodString,
  Awaited<ReturnType<typeof threadWaiverKey>> | "rate"
> = {
  bound: z.string(),
  open: async (
    token,
  ): Promise<DoorOpening<Awaited<ReturnType<typeof threadWaiverKey>> | "rate">> => {
    const ctx = await contextFor(token);
    if (!ctx.ok) return { ok: true, opened: ctx.reason === "rate_limited" ? "rate" : null };
    if (ctx.data.identityHeld) return { ok: true, opened: null };
    return {
      ok: true,
      opened: await threadWaiverKey(ctx.db, { shopId: ctx.data.shop.id, bookingId: ctx.bookingId }),
    };
  },
};

/** The doctor's page's unlock, on the diver's own link (`revealDoctorAnswersAction`'s twin). */
export const revealDoctorAnswersFromReady = defineTokenAnswer({
  door: threadDoctorDoor,
  takes: "state",
  run: async (key, _input, { form }): Promise<DoctorAnswersState> => {
    if (key === "rate") return { status: "rate" };
    if (!key) return { status: "closed" };
    return revealDoctorAnswersFor(key, form);
  },
});

/** The doctor's form, sent from the diver's own link (`sendDoctorFormAction`'s twin). */
export const sendDoctorFormFromReady = defineTokenAnswer({
  door: threadDoctorDoor,
  takes: "state",
  run: async (key, _input, { form }): Promise<DoctorFormState> => {
    if (key === "rate") return { status: "rate" };
    if (!key) return { status: "closed" };
    return sendDoctorFormFor(key, form);
  },
});
