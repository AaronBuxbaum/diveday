"use server";

import { z } from "zod";
import { confirmCarriedFacts } from "@/db/bookings/bookings";
import { getDb } from "@/db/client";
import {
  getCourseFormsForBooking,
  verifyCourseFormsLink,
} from "@/db/training/course-forms-enrollment";
import { type SignCourseFormOutcome, signCourseFormForLink } from "@/db/training/course-forms-sign";
import { recordBookingEmergencyContact } from "@/db/waivers/waivers";
import { defineTokenAction, go, type TokenDoor } from "@/features/platform/token-action";
import { emergencyContactSchema, readEmergencyContact } from "@/lib/messages/contact";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { base } from "./action-helpers";
import { readyWriteDoor } from "./ready-doors";

/**
 * **Who to call**, on its own.
 *
 * New reach for the readiness capability — the emergency contact has been
 * written from the *waiver* token until now — and bounded the same way that one
 * is: the shared `emergencyContactSchema` (max 120/40, the bound CR-014 added
 * precisely because this page's equivalent action once had none), and
 * `recordBookingEmergencyContact`, which resolves the person from the booking the
 * verified capability names rather than from anything posted.
 *
 * It never blanks a field, which is that writer's own standing rule: a diver
 * who submits an empty box keeps what is on file. A contact on a manifest is
 * safety data, and a silent clear is worse than a stale one.
 *
 * **The two boxes move together.** This form prefills from the record, so a
 * new name typed over a cleared number is not a partial edit to merge: merging
 * it would keep the *old* contact's phone under the new contact's name, which
 * dials a stranger on the one day it matters (`readEmergencyContact`). Refused
 * here, on its own notice, because the writer can only decline it silently.
 */
export const saveEmergencyContactFromReady = defineTokenAction({
  door: readyWriteDoor,
  run: async (ctx, _input, { form: formData }) => {
    const { token } = ctx;
    const parsed = emergencyContactSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) return go(`${base(token)}?error=contact`);
    const submitted = readEmergencyContact({
      name: parsed.data.emergencyContactName,
      phone: parsed.data.emergencyContactPhone,
    });
    if (submitted.kind === "half") return go(`${base(token)}?error=contact-pair`);
    const saved = await recordBookingEmergencyContact(ctx.db, {
      shopId: ctx.data.shop.id,
      bookingId: ctx.bookingId,
      name: parsed.data.emergencyContactName,
      phone: parsed.data.emergencyContactPhone,
      actor: "bearer",
    });
    if (!saved) return go(`${base(token)}?error=contact`);
    await confirmCarriedFacts(ctx.db, { shopId: ctx.data.shop.id, bookingId: ctx.bookingId });
    return go(`${base(token)}?saved=contact`, { revalidate: [base(token)] });
  },
});

const courseFormSignSchema = z.object({
  formVersionId: z.uuid(),
  displayedDigest: z.string().regex(/^[0-9a-f]{64}$/),
  signerName: z.string().trim().max(120),
  acknowledged: z.literal("on").optional(),
  guardianName: z.string().trim().max(120).optional(),
  guardianRelationship: z.string().trim().max(40).optional(),
  guardianAcknowledged: z.literal("on").optional(),
});

/** Each refusal's one word on the URL; the page picks the sentence. */
const COURSE_FORM_ERROR: Record<Exclude<SignCourseFormOutcome, { ok: true }>["reason"], string> = {
  unavailable: "unavailable",
  version_changed: "version",
  invalid_signature: "agreement",
  name_mismatch: "name",
  guardian_required: "guardian",
  guardian_invalid: "guardian",
};

/**
 * **Sign one course form from the diver's link** (ADR 20261008-course-forms).
 * Either link that opens the forms page may sign on it — the readiness link
 * or the forms-only one (`verifyCourseFormsLink`), rate-limited before it
 * verifies, like every action here — and nothing else in this file accepts the
 * forms-only one. `signCourseFormForLink` rechecks the capability and everything else against the booking
 * itself: a held seat, the typed name is the student's, the version is one the
 * course asks for, a minor's form carries a guardian. Back to the forms page
 * while any are owed, then to the prep page when the link can open it.
 */
export const signCourseFormFromReady = defineTokenAction({
  door: courseFormsDoor(),
  run: async ({ db, link, token }, _input, { form }) => {
    const forms = `${base(token)}/forms`;
    const parsed = courseFormSignSchema.safeParse(Object.fromEntries(form));
    if (!parsed.success) return go(`${forms}?error=agreement`);
    const guardianPosted =
      parsed.data.guardianName !== undefined || parsed.data.guardianRelationship !== undefined;
    const signed = await signCourseFormForLink(db, {
      token,
      shopId: link.shopId,
      bookingId: link.bookingId,
      formVersionId: parsed.data.formVersionId,
      displayedDigest: parsed.data.displayedDigest,
      signerName: parsed.data.signerName,
      agreed: parsed.data.acknowledged === "on",
      guardian: guardianPosted
        ? {
            name: parsed.data.guardianName ?? "",
            relationship: parsed.data.guardianRelationship ?? "",
            agreed: parsed.data.guardianAcknowledged === "on",
          }
        : undefined,
    });
    if (!signed.ok) return go(`${forms}?error=${COURSE_FORM_ERROR[signed.reason]}`);
    const left = await getCourseFormsForBooking(db, link.shopId, link.bookingId);
    if (left && left.outstanding.length > 0) {
      return go(`${forms}?signed=1`, { revalidate: [forms] });
    }
    // A forms-only link has no prep page to return to; its forms page says done.
    if (link.formsOnly) return go(forms, { revalidate: [forms] });
    return go(`${base(token)}?saved=course-forms`, { revalidate: [base(token)] });
  },
});

type CourseFormsLink = NonNullable<Awaited<ReturnType<typeof verifyCourseFormsLink>>>;

/**
 * The course forms' door: the readiness link's throttle, then
 * `verifyCourseFormsLink`, which also opens the forms-only link. Both
 * refusals land on the forms page.
 */
function courseFormsDoor(): TokenDoor<
  z.ZodString,
  { db: Awaited<ReturnType<typeof getDb>>; link: CourseFormsLink; token: string }
> {
  return {
    bound: z.string(),
    open: async (token) => {
      const forms = `${base(token)}/forms`;
      const ip = await clientIp();
      if (
        !(await checkRateLimit(rateLimitKey("readiness-token", ip), RATE_LIMITS.capabilityAction))
          .allowed
      ) {
        return { ok: false, landing: go(`${forms}?error=rate`) };
      }
      const db = await getDb();
      const link = await verifyCourseFormsLink(db, token);
      if (!link) return { ok: false, landing: go(forms) };
      return { ok: true, opened: { db, link, token } };
    },
  };
}
