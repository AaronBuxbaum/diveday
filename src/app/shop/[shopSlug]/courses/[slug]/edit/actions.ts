"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import { getShopById } from "@/db/shop-setup/shops";
import { readForm } from "@/features/platform/form-parse";
import {
  type ActionContext,
  arrive,
  defineAction,
  defineAnswer,
  land,
  type StaffSession,
} from "@/features/platform/server-action";
import {
  editCourseContent,
  getCourseBySlug,
  pullCourseTemplateUpdates,
  setCourseVisibility,
} from "@/features/training/courses";
import { toShopCurrency } from "@/lib/money/money";
import { MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION } from "@/lib/platform/image-limits";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { publicCoursePath } from "@/lib/public-site/public-routes";
import { parseLines } from "@/lib/training/courses";
import { planSpanishBoxes, writeSpanishBoxes } from "../../../dive-sites/spanish-boxes";
import { editCourseGate } from "../../course-gates";
import { readCoursePhotos, readCourseSections, refuseBrokenDepths } from "./course-content-checks";
import {
  type CourseContentValue,
  type CourseExtras,
  contentSchemaFor,
  courseExtrasForm,
  type EditedCourse,
  type SavedImage,
  uploadImage,
} from "./course-content-form";
import { dropSupersededPhotos, saveCourseCodes, saveCourseTerms } from "./course-content-writes";
import {
  planCourseFormRequirements,
  writeCourseFormRequirements,
} from "./course-form-requirements";

export const saveCourseContentAction = defineAnswer({
  gate: "staff",
  asks: editCourseGate,
  bound: z.string(),
  run: async (ctx, _input, slug) => {
    const { session: staff, db, form: formData } = ctx;
    const base = ctx.path("courses", slug, "edit");
    const courses = ctx.path("courses");

    if (!(await ctx.allowed())) return ctx.refuse(`${base}?error=not-authorized`);
    const course = await getCourseBySlug(db, staff.user.shopId, slug);
    if (!course) redirect(noticeUrl(courses, "invalid"));
    // Loaded before parsing, not after: the shop's own currency is what decides
    // both what the numbers in the price boxes mean and how large one may be.
    const shop = await getShopById(db, staff.user.shopId);
    if (!shop) redirect(noticeUrl(courses, "invalid"));
    const currency = toShopCurrency(shop.currency);

    const parsed = contentSchemaFor(currency).safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      // The first failing field, so the page can anchor and highlight it rather than leaving a
      // fifteen-input form to one generic "check the fields" message with no clue which one.
      const field = parsed.error.issues[0]?.path[0];
      redirect(`${base}?error=invalid${typeof field === "string" ? `&field=${field}` : ""}`);
    }
    const value = parsed.data;

    const newGalleryFiles = formData
      .getAll("galleryImageFiles")
      .filter((file): file is File => file instanceof File && file.size > 0);
    if (newGalleryFiles.length > MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION) {
      redirect(`${base}?error=too-many-photos`);
    }

    const extras = readForm(courseExtrasForm, formData);
    const hero = await uploadImage(extras.heroImageFile);
    const gallery = await Promise.all(newGalleryFiles.map(uploadImage));
    // Everything stored by this request.
    const uploadedUrls = [hero, ...gallery]
      .map((image) => image.url)
      .filter((url): url is string => Boolean(url));
    const progress = { landed: false };
    try {
      return await persistCourseContent({
        ctx,
        db,
        staff,
        base,
        course,
        value,
        currency,
        formData,
        extras,
        hero,
        gallery,
        progress,
      });
    } finally {
      if (!progress.landed) {
        for (const url of uploadedUrls) {
          await queueAndAttemptMediaDeletion(db, {
            shopId: staff.user.shopId,
            kind: "course_photo",
            url,
          });
        }
      }
    }
  },
});

/**
 * Everything after the photos are stored: the checks that can still refuse the save and the writes.
 */
async function persistCourseContent(input: {
  ctx: ActionContext;
  db: AppDb;
  staff: StaffSession;
  base: string;
  course: EditedCourse;
  value: CourseContentValue;
  currency: ReturnType<typeof toShopCurrency>;
  formData: FormData;
  extras: CourseExtras;
  hero: SavedImage;
  gallery: SavedImage[];
  progress: { landed: boolean };
}) {
  const {
    ctx,
    db,
    staff,
    base,
    course,
    value,
    currency,
    formData,
    extras,
    hero,
    gallery,
    progress,
  } = input;
  const photos = readCoursePhotos({ base, course, formData, extras, hero, gallery });
  const sections = readCourseSections({ base, course, value });
  refuseBrokenDepths(base, value, sections);

  // **The course page's one Save writes its forms and its Spanish too**.
  const formsPlan = formData.has("formsSection")
    ? await planCourseFormRequirements(db, staff.user, course.id, formData)
    : null;
  if (formsPlan && !formsPlan.ok) redirect(noticeUrl(`${base}#forms`, formsPlan.notice));
  const spanish = await planSpanishBoxes(
    db,
    staff.user.shopId,
    { kind: "course", id: course.id },
    { summary: { text: value.summary, maxLength: 200 } },
    formData,
  );
  if (!spanish.ok) {
    redirect(`${base}?error=${spanish.reason === "stale" ? "spanish-stale" : "spanish-refused"}`);
  }

  // The row's edit generation as this page last saw it.
  const expectedVersion = Number.parseInt(extras.expectedVersion, 10);

  const { shopId } = staff.user;
  // One transaction: a page saved without its prices or forms would also have moved its edit
  // generation on, so trying again would be refused as somebody else's edit.
  const outcome = await db.transaction(async (tx) => {
    const saved = await editCourseContent(
      tx,
      shopId,
      course.id,
      {
        summary: value.summary,
        overview: value.overview,
        heroImageUrl: photos.heroImageUrl,
        heroImageAlt: photos.heroImageAlt,
        galleryPhotos: photos.galleryPhotos,
        durationText: value.durationText,
        groupSizeText: value.groupSizeText,
        prerequisiteNote: value.prerequisiteNote,
        includes: parseLines(value.includes),
        excludes: parseLines(value.excludes),
        scheduleDays: sections.scheduleDays,
        faqs: sections.faqs,
        learningMaterials: sections.learningMaterials,
      },
      { expectedVersion: Number.isNaN(expectedVersion) ? null : expectedVersion },
    );
    if (!saved.ok) return saved;
    await saveCourseCodes(tx, shopId, course, value, sections.codes);
    await saveCourseTerms(tx, shopId, course, { value, currency, extras, formData });
    const formsRefused = formsPlan?.ok
      ? await writeCourseFormRequirements(tx, formsPlan.write)
      : null;
    if (!formsRefused) {
      await writeSpanishBoxes(tx, shopId, { kind: "course", id: course.id }, spanish.boxes);
    }
    return { ok: true as const, formsRefused };
  });
  // **Refused, and the page keeps what you typed.** Returning rather than redirecting is the whole
  // point: a redirect re-renders the form from the database, which would throw away the very work
  // this refusal exists to protect.
  if (!outcome.ok && outcome.reason === "conflict") {
    return { ok: false as const, reason: "conflict" as const };
  }
  // The course is gone — deleted from another tab, or never this shop's. There is nothing to price
  // and nothing to revalidate, and carrying on would tell the staffer their edit saved.
  if (!outcome.ok) notFound();
  progress.landed = true;
  if (outcome.formsRefused) redirect(noticeUrl(`${base}#forms`, outcome.formsRefused));
  // Every roster and prep page reading this course's readiness changes with it.
  if (formsPlan) ctx.revalidate(ctx.path(), "layout");

  await dropSupersededPhotos(db, staff.user.shopId, course, photos);

  // The page the diver reads is a different route from the one staff just
  // saved; both have to go stale or the edit looks like it did not take.
  return arrive(land(base, "saved"));
}

/**
 * Pull a newer code-owned template revision into one shop course. The mode is
 * bound into the form action, so a browser cannot turn the safe button into a
 * replace without submitting a different, visibly labelled form.
 */
export const pullCourseTemplateUpdatesAction = defineAction({
  gate: "staff",
  asks: editCourseGate,
  bound: z.object({ slug: z.string(), mode: z.string() }),
  run: async (ctx, _input, { slug, mode }) => {
    const { session: staff, db, shopSlug } = ctx;
    const base = ctx.path("courses", slug, "edit");
    if (!(await ctx.allowed())) return ctx.refuse(`${base}?error=not-authorized`);
    const course = await getCourseBySlug(db, staff.user.shopId, slug);
    if (!course) redirect(noticeUrl(ctx.path("courses"), "invalid"));

    const parsedMode = z.enum(["preserve-shop-edits", "replace-template-copy"]).safeParse(mode);
    if (!parsedMode.success) redirect(noticeUrl(base, "template-update-unavailable"));
    const result = await pullCourseTemplateUpdates(
      db,
      staff.user.shopId,
      course.id,
      parsedMode.data,
      staff.user.personId,
    );
    if (result.status !== "updated") redirect(noticeUrl(base, "template-update-unavailable"));

    return land(
      base,
      parsedMode.data === "preserve-shop-edits" ? "template-updated" : "template-replaced",
      { also: [ctx.path("courses", slug), publicCoursePath(shopSlug, course.slug)] },
    );
  },
});

/**
 * Take the course off the diver-facing catalog, or put it back. No redirect and no notice: the
 * header line and the button's own word both flip on the render this revalidation causes, and a
 * same-page redirect would reset scroll to the top of a four-thousand-pixel form.
 */
export const setCourseVisibilityAction = defineAnswer({
  gate: "staff",
  asks: editCourseGate,
  bound: z.object({ slug: z.string(), courseId: z.string() }),
  run: async (ctx, _input, { slug, courseId }): Promise<void> => {
    const { db, shopId } = ctx;
    if (!(await ctx.allowed())) {
      return ctx.refuse(`${ctx.path("courses", slug, "edit")}?error=not-authorized`);
    }
    const live = await getCourseBySlug(db, shopId, slug);
    if (!live || live.id !== courseId) notFound();
    await setCourseVisibility(db, shopId, courseId, !live.isActive);
    ctx.revalidate(ctx.path("courses", slug, "edit"));
    ctx.revalidate(ctx.path("courses"));
  },
});
