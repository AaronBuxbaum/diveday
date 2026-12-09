"use server";

import { z } from "zod";
import type { WaiverKey } from "@/db/waivers/waivers";
import { partySeatWaiverKey } from "@/features/bookings/seat-claims";
import {
  type DoorOpening,
  defineTokenAction,
  defineTokenAnswer,
  go,
  type TokenDoor,
} from "@/features/platform/token-action";
import { uuidParam } from "@/lib/platform/uuid";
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
import { base, contextFor, partySeatWaiverPath } from "./action-helpers";
import { readyWriteDoor } from "./ready-doors";

/**
 * **A party lead signs a child's release on their own link**
 * (H-20261014-parent-signs-minor-release). The lead's readiness link is the
 * whole authority, checked on every act by `readyWriteDoor`; the seat id in the URL only says which of the lead's
 * seats, and `partySeatWaiverKey` re-reads that the panel's door on it is
 * still open. No waiver link and no cookie: the lead never leaves their own
 * link, and lands back on their party panel once it is signed.
 */

const panel = (token: string) => `${base(token)}#party-seats`;

type SigningOpened = SigningDoor & { token: string };

/**
 * The signing door: the lead's key to the seat's release, only while a
 * parent's signature is owed (`sign`), and only on the release the page drew,
 * so a signature lands on the words read. A seat id that is not one of the
 * lead's open doors bounces to the lead's panel.
 */
const signDoor: TokenDoor<z.ZodTuple<[z.ZodString, z.ZodString, z.ZodString]>, SigningOpened> = {
  bound: z.tuple([z.string(), z.string(), z.string()]),
  open: async ([token, seatBookingId, drawnRecordId]): Promise<DoorOpening<SigningOpened>> => {
    if (!uuidParam(seatBookingId)) return { ok: false, landing: go(panel(token)) };
    const opening = await readyWriteDoor.open(token);
    if (!opening.ok) return opening;
    const ctx = opening.opened;
    const opened = await partySeatWaiverKey(ctx.db, {
      shopId: ctx.data.shop.id,
      leadBookingId: ctx.bookingId,
      seatBookingId,
    });
    if (!opened) return { ok: false, landing: go(panel(token)) };
    const path = partySeatWaiverPath(token, seatBookingId);
    if (opened.door !== "sign" || opened.key.recordId !== drawnRecordId) {
      return { ok: false, landing: go(path) };
    }
    return { ok: true, opened: { key: opened.key, path, token } };
  },
};

export const saveMinorWaiverDraft = defineTokenAction({
  door: signDoor,
  run: async (door, _input, { form }) => saveWaiverDraftThrough(door, form),
});

/**
 * Sign, then back to the lead's party panel, so the next child is one tap
 * away. A referral lands on the release's receipt first, which carries the
 * physician instructions and the doctor's page.
 */
export const completeMinorWaiver = defineTokenAction({
  door: signDoor,
  run: async (door, _input, { form }) => {
    const { status } = await completeWaiverThrough(door, form);
    if (status === "medical_review") return go(door.path, { revalidate: [door.path] });
    return go(panel(door.token), { revalidate: [base(door.token)] });
  },
});

type DoctorKey = WaiverKey | "rate" | null;

/**
 * The doctor's page's key: only once the parent's signature sent it to a
 * physician. Always opens: the doctor's page answers a refusal in place.
 */
const doctorDoor: TokenDoor<z.ZodTuple<[z.ZodString, z.ZodString]>, DoctorKey> = {
  bound: z.tuple([z.string(), z.string()]),
  open: async ([token, seatBookingId]): Promise<DoorOpening<DoctorKey>> => {
    if (!uuidParam(seatBookingId)) return { ok: true, opened: null };
    const ctx = await contextFor(token);
    if (!ctx.ok) return { ok: true, opened: ctx.reason === "rate_limited" ? "rate" : null };
    if (ctx.data.identityHeld) return { ok: true, opened: null };
    const opened = await partySeatWaiverKey(ctx.db, {
      shopId: ctx.data.shop.id,
      leadBookingId: ctx.bookingId,
      seatBookingId,
    });
    return { ok: true, opened: opened?.door === "physician" ? opened.key : null };
  },
};

export const revealMinorDoctorAnswers = defineTokenAnswer({
  door: doctorDoor,
  takes: "state",
  run: async (key, _input, { form }): Promise<DoctorAnswersState> => {
    if (key === "rate") return { status: "rate" };
    if (!key) return { status: "closed" };
    return revealDoctorAnswersFor(key, form);
  },
});

export const sendMinorDoctorForm = defineTokenAnswer({
  door: doctorDoor,
  takes: "state",
  run: async (key, _input, { form }): Promise<DoctorFormState> => {
    if (key === "rate") return { status: "rate" };
    if (!key) return { status: "closed" };
    return sendDoctorFormFor(key, form);
  },
});
