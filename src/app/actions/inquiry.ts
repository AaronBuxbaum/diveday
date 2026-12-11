"use server";

import { after } from "next/server";
import { z } from "zod";
import { askForDate } from "@/db/bookings/interests";
import { getDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { blankAsAbsent, formValue, parseForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, publicDoor } from "@/features/platform/token-action";
import { getCourseBySlug } from "@/features/training/courses";
import { publicRecoveryActivity } from "@/features/trips/recovery-activities";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { toDiverLocale } from "@/i18n/settings";
import { deliverableShopContactEmail } from "@/lib/messages/notifications";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { COURSE_INQUIRY_EXPERIENCE, type InquiryFormState } from "@/lib/training/course-inquiry";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";

/** A `<input type="date">` value, refused unless it is a date that exists. */
const calendarDate = z.string().refine(isValidCalendarDate);

const inquirySchema = z.object({
  recoveryActivityId: blankAsAbsent(z.uuid()),
  interest: blankAsAbsent(z.string().trim().max(200)),
  name: blankAsAbsent(z.string().trim().max(120)),
  email: blankAsAbsent(z.email().max(200)),
  phone: blankAsAbsent(z.string().trim().max(30)),
  preferredDate: blankAsAbsent(calendarDate),
  alternateDate: blankAsAbsent(calendarDate),
  timing: blankAsAbsent(z.string().trim().max(200)),
  divers: blankAsAbsent(z.coerce.number().int().min(1).max(MAX_PUBLIC_PARTY_SIZE)),
  experience: blankAsAbsent(z.enum(COURSE_INQUIRY_EXPERIENCE)),
  message: blankAsAbsent(z.string().trim().max(1500)),
  charter: formValue().transform((value) => value === "true"),
  /** The "Flexible dates" checkbox: `on` from the browser, `true` from a script; nothing else. */
  dateFlexible: formValue().transform((value) => value === "on" || value === "true"),
});

/**
 * A request the shop cannot answer is not an interest. The composer asks for both an
 * email and a phone and requires neither on its own, because a diver on a dock
 * may have only one of the two — but one of them has to be there, or the row
 * records a question with no way back to whoever asked it. Enforced here as
 * well as in the composer: the client guard is the courtesy, this is the rule.
 */
function hasReplyPath(input: { email?: string; phone?: string }): boolean {
  return Boolean(input.email?.trim() || input.phone?.trim());
}

export type { InquiryFormState };

/**
 * Records a diver's request for a date, from either surface that asks for one:
 * a course page (`courseSlug` bound from its URL) or the shop's schedule page
 * (`courseSlug` null, and the request says what it is about in `interest`).
 *
 * Shared rather than duplicated because the two differ in exactly one field,
 * and because the either-or below — a request names a course *or* an interest
 * — has to hold identically on both, or the check constraint on
 * `interests` (`interests_scope_columns`) becomes the thing a diver meets instead of a sentence.
 *
 * `shopSlug`/`courseSlug` are bound server-side from the calling page's own URL
 * params, never taken from the submitted form — the same discipline
 * `askAnytimeAction` uses for `shopSlug`.
 */
export const submitInquiryAction = defineTokenAnswer({
  door: publicDoor(z.tuple([z.string(), z.string().nullable()])),
  takes: "state",
  run: ([shopSlug, courseSlug], _input, { form }) => submitInquiry(shopSlug, courseSlug, form),
});

async function submitInquiry(
  shopSlug: string,
  courseSlug: string | null,
  formData: FormData,
): Promise<InquiryFormState> {
  // Resolved here, not passed back as a code: this state reaches
  // DateRequestForm.tsx straight off the transition, with no Server Component
  // render in between to translate it first.
  const t = diverTranslator(await requestLocale());
  const ip = await clientIp();
  if (
    !(await checkRateLimit(rateLimitKey("course-inquiry", ip), RATE_LIMITS.courseInquiry)).allowed
  ) {
    return { error: t("common.rateLimited") };
  }

  const parsed = parseForm(inquirySchema, formData);
  if (!parsed.ok) return { error: t("inquiry.errors.invalid") };
  if (!hasReplyPath(parsed.data)) return { error: t("inquiry.errors.contactRequired") };

  const db = await getDb();
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop) return { error: t("inquiry.errors.unavailable") };
  // A request for a day with no course named is the shopfront's "ask for a
  // day", which a shop can switch off (ADR 20261005-optional-shop-features).
  // A course page's own inquiry is not: that is how a course converts.
  if (!courseSlug && !shop.dateRequestsEnabled) return { error: t("inquiry.errors.unavailable") };

  const activityId = parsed.data.recoveryActivityId;
  if (activityId && courseSlug) return { error: t("inquiry.errors.unavailable") };
  const activity = activityId ? await publicRecoveryActivity(db, shop.id, activityId) : null;
  if (activityId && !activity) return { error: t("inquiry.classroom.unavailable") };
  const course = courseSlug ? await getCourseBySlug(db, shop.id, courseSlug) : null;
  // A hidden course isn't offered anymore, from a diver's point of view —
  // the form itself only renders on the visible page, so reaching here for one
  // means the slug was guessed or the shop hid it mid-submit.
  if (courseSlug && !course?.isActive) return { error: t("inquiry.errors.unavailable") };

  const {
    interest,
    name,
    email,
    phone,
    preferredDate,
    alternateDate,
    timing,
    divers,
    experience,
    message,
    charter,
    dateFlexible,
  } = parsed.data;
  // The either-or, in the diver's own words rather than as a constraint
  // violation: a request with no course in the URL and nothing typed into
  // "what would you like to dive?" is about nothing.
  if (!course && !activity && !interest) return { error: t("inquiry.errors.interestRequired") };

  const record = await askForDate(db, {
    shopId: shop.id,
    courseId: course?.id ?? null,
    interest: course ? null : activity ? `${activity.title} [${activity.id}]` : interest,
    name,
    email,
    phone,
    experienceLevel: experience,
    timing,
    preferredDate,
    alternateDate,
    dateFlexible,
    partySize: divers,
    message,
    // A private charter: only off the shopfront's own form,
    // at a shop that runs boats and keeps charters on. Anything else is an
    // ordinary request, whatever the form carried.
    charter: charter && !course && !activity && shop.privateChartersEnabled && shop.hasBoatDiving,
  });

  // Best-effort: a stalled or failed send must never risk timing out the
  // response the diver is waiting on for their submitted state (the same
  // deferral onboardAction uses for its own founder/welcome sends).
  // **Only to a mailbox the shop has proved it reads**. This send
  // carries the diver's name, address, phone, experience and free text, so an
  // unverified address here is worse than the `Reply-To` that ticket was about:
  // a reply-to only leaks when a diver hits reply, this pushes the record
  // unprompted from a public page, on every submission. Nothing is lost by
  // waiting — the request is already a date interest and staff read it at
  // `/shop/<slug>/requests`; what waits is the nudge.
  const contactEmail = deliverableShopContactEmail(shop);
  if (contactEmail) {
    after(async () => {
      await sendNotification(await getDb(), {
        kind: "interest_received",
        interestId: record.id,
        shopId: shop.id,
        to: contactEmail,
        locale: toDiverLocale(shop.defaultLocale),
        shopName: shop.name,
        // Classroom context comes from the scoped live activity, never a posted title.
        courseTitle: course?.title ?? activity?.title ?? (interest as string),
        inquirerName: name,
        inquirerEmail: email,
        inquirerPhone: phone,
        experience,
        timing,
        preferredDate,
        alternateDate,
        dateFlexible,
        divers,
        message,
      }).catch(() => ({ status: "failed" as const }));
    });
  }

  // **The diver hears it arrived**. "We'll be in
  // touch" used to be the whole of it, and the only message DiveDay sent went
  // to the shop. Only to an address the diver gave, and carrying nothing they
  // typed (`interestReceivedAckEmail`); best-effort, after the response,
  // like the shop's note above. Two a day per address at most, across shops:
  // the address is whatever was typed, so the IP bucket alone would let one
  // inbox be written to in the shop's name on every submission. Past that the
  // acknowledgment is dropped and the request still stands.
  if (
    email &&
    (
      await checkRateLimit(
        rateLimitKey("course-inquiry-ack", email.trim().toLowerCase()),
        RATE_LIMITS.courseInquiryAck,
      )
    ).allowed
  ) {
    const locale = await requestLocale(shop.defaultLocale);
    after(async () => {
      await sendNotification(await getDb(), {
        kind: "interest_received_ack",
        interestId: record.id,
        shopId: shop.id,
        to: email,
        locale,
        shopName: shop.name,
        timezone: shop.timezone,
        ...(course ? { courseTitle: course.title } : {}),
        ...(preferredDate ? { preferredDate } : {}),
        ...(alternateDate ? { alternateDate } : {}),
        ...(shop.contactPhone ? { shopPhone: shop.contactPhone } : {}),
        ...(shop.deskHoursConfirmedAt
          ? {
              deskHours: {
                opensMinute: shop.deskOpensMinute,
                closesMinute: shop.deskClosesMinute,
              },
            }
          : {}),
      }).catch(() => ({ status: "failed" as const }));
    });
  }

  return { success: true };
}
