import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { AssistFillButton } from "@/components/assists/AssistFillButton";
import type { EditorSectionRef } from "@/components/editor/EditorSection";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { DisclosureRowList } from "@/components/ui/disclosure";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { FormStatus, StickyFormActions } from "@/components/ui/form";
import { ShopNotice } from "@/components/ui/outcome";
import { getCourseEditPage } from "@/features/training/course-edit-page";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { translationBoxId } from "@/lib/ai/assists/shop-translate";
import { toShopCurrency } from "@/lib/money/money";
import { STAFF_DESTINATION_LABEL_KEYS } from "@/lib/platform/staff-destinations";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { publicCoursePath } from "@/lib/public-site/public-routes";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { loadTranslationBox } from "../../../_components/ShopTextTranslation";
import { draftCourseSummaryAction } from "../../../content-assist-actions";
import { SpanishBox } from "../../../dive-sites/_components/SiteAssists";
import { ConflictGuardedForm } from "./_components/ConflictGuardedForm";
import {
  CourseEnrollSection,
  CourseFeeCoversSection,
  CourseGlanceSection,
} from "./_components/CourseDetailSections";
import {
  CourseFormsRequirement,
  loadCourseFormsRequirement,
} from "./_components/CourseFormsRequirement";
import { CoursePhotosSection } from "./_components/CoursePhotosSection";
import { CoursePitchPricingSections } from "./_components/CoursePitchPricingSections";
import { CourseDayByDaySection, CourseFaqSection } from "./_components/CourseScheduleFaqSections";
import { CourseTemplateUpdatesPanel } from "./_components/CourseTemplateUpdatesPanel";
import { ElearningCodesSection } from "./_components/ElearningCodesSection";
import { courseEditNotices, refusedSectionId } from "./_components/edit-notices";
import { LearningMaterialsSection } from "./_components/LearningMaterialsSection";
import { StudentsBelowLevel } from "./_components/StudentsBelowLevel";
import { courseTemplateFieldLabels } from "./_components/template-field-labels";
import { UnsavedChangesGuard, UnsavedChangesNote } from "./_components/UnsavedChangesGuard";
import {
  pullCourseTemplateUpdatesAction,
  saveCourseContentAction,
  setCourseVisibilityAction,
} from "./actions";
import {
  COURSE_EDITOR_CLOSED_SECTIONS,
  COURSE_EDITOR_OPEN_SECTIONS,
  type CourseEditorSectionDefinition,
} from "./course-editor-sections";

const EDITOR_WORDS = [
  "courses.dayByDay",
  "courses.faq",
  "courses.materials",
  "courses.edit.optionalHint",
  "courses.edit.oneItemPerLine",
  "deskAssists.translate.label",
  "deskAssists.translate.draft",
  "deskAssists.translate.stale",
  "deskAssists.drafting",
  "deskAssists.nothing",
] as const;

export async function EditCoursePageBody({
  surface: { session, db, shop },
  params: { shopSlug, slug },
  searchParams: { notice, error, field },
}: StaffPageBodyProps<
  { shopSlug: string; slug: string },
  { notice?: string; error?: string; field?: string }
>) {
  if (!shop.coursesEnabled) redirect(`/shop/${shopSlug}`);
  const page = await getCourseEditPage(db, shop.id, slug, session.user.personId, {
    afterTemplatePull: notice?.startsWith("template-") ?? false,
  });
  if (!page) notFound();
  const { course, templateUpdate } = page;
  // **Anyone who runs a course may schedule it; only an owner or manager
  // rewrites it.** The editor is not drawn for anyone else: a course they may
  // run lands on the board with it preselected, a hidden one on the roster.
  if (!page.can.edit) {
    redirect(
      course.isActive
        ? `/shop/${shopSlug}/schedule/board?course=${course.id}`
        : shopPath(shopSlug, "courses"),
    );
  }
  const locale = await requestLocale(shop.defaultLocale);
  const currency = toShopCurrency(shop.currency);
  const t = staffTranslator(locale);

  const saveAction = saveCourseContentAction.bind(null, slug);

  // The catalog toggle's course, bound rather than posted (`setCourseVisibilityAction`).
  const visibilityAction = setCourseVisibilityAction.bind(null, { slug, courseId: course.id });
  const canAssist = page.can.assist;
  const summaryTranslation = await loadTranslationBox(
    db,
    shop,
    { kind: "course", id: course.id, field: "summary" },
    course.summary,
  );
  const formsPanel = await loadCourseFormsRequirement(
    db,
    { shopId: shop.id, courseId: course.id, notice },
    t,
  );
  const preserveTemplateAction = pullCourseTemplateUpdatesAction.bind(null, {
    slug,
    mode: "preserve-shop-edits",
  });
  const replaceTemplateAction = pullCourseTemplateUpdatesAction.bind(null, {
    slug,
    mode: "replace-template-copy",
  });

  const { messages, errors } = courseEditNotices(t);
  // `Object.hasOwn`, not `messages[notice]` / `errors[error]`: both params are attacker-supplied,
  // and a bare lookup walks the prototype — `?notice=constructor` resolved to a *function*, which
  // React then tried to render as a child (src/lib/platform/staff-notices.ts).
  const noticeText = noticeFromParam(notice, messages);
  const errorText = noticeFromParam(error, errors);

  const levelAge =
    (course.minimumCertificationLevel
      ? t("courses.edit.orHigher", {
          level: t(`shared.readiness.certificationLevels.${course.minimumCertificationLevel}`),
        })
      : t("courses.edit.openToUncertified")) +
    (course.minimumAge ? t("courses.edit.ageSuffix", { age: course.minimumAge }) : "");

  // The ordered IDs and their label keys are shared with the loading skeleton.
  const sections: EditorSectionRef[] = [
    ...COURSE_EDITOR_OPEN_SECTIONS,
    ...COURSE_EDITOR_CLOSED_SECTIONS,
  ].map(({ id, labelKey }) => ({ id, label: t(labelKey) }));
  const unsavedTag = t("shared.formDraft.unsavedSection");
  // A closed section a refusal names opens, so the box to fix is in view.
  const refusedSection = refusedSectionId(error, field);
  const openRef = ({ id, labelKey }: CourseEditorSectionDefinition) => ({
    id,
    label: t(labelKey),
    unsavedTag,
  });
  const closedRef = (section: CourseEditorSectionDefinition) => ({
    ...openRef(section),
    closed: true,
    open: refusedSection === section.id,
  });
  const [pitch, pricing, glance, dayByDay] = COURSE_EDITOR_OPEN_SECTIONS;
  const [photos, enroll, feeCovers, materials, codes, faq] = COURSE_EDITOR_CLOSED_SECTIONS;
  const formsSection = {
    id: "forms",
    label: t("courses.edit.forms.legend"),
    closed: true,
    open: Boolean(notice?.startsWith("forms-")),
  };
  // The unsaved sentence names the forms section too.
  const noteSections: readonly EditorSectionRef[] = [
    ...sections,
    { id: formsSection.id, label: formsSection.label },
  ];

  // "Schedule a session" on every published course, for whoever may schedule: the roster row shows
  // "Schedule" only on a course the shop has run, so this is the first session's door; after it the
  // course has been on the board and the row shows "Schedule" by itself.
  const offersSchedule = course.isActive;

  const templateFieldLabels = courseTemplateFieldLabels(t);

  return (
    // The form's own measure: the jump rail that widened this page from `lg` up is gone.
    <StaffPage width="reading">
      <FlashParams params={["notice", "error", "field"]} />
      <div>
        <ShopPageHeader
          eyebrow={t(STAFF_DESTINATION_LABEL_KEYS.courses)}
          title={course.title}
          actions={
            offersSchedule ? (
              // The board's add panel, with this course preselected (`?course=`
              // shapes the title too): the one trip-creation path, never a
              // second one (ADR 20260806-one-trip-create-form).
              <Link
                href={`/shop/${shopSlug}/schedule/board?course=${course.id}`}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("courses.edit.scheduleSession")}
              </Link>
            ) : undefined
          }
          meta={
            course.isActive ? (
              <p className="text-sm text-muted">
                {t("courses.edit.liveAt")}{" "}
                <Link
                  href={publicCoursePath(shopSlug, slug)}
                  className="font-medium text-primary hover:underline"
                >
                  {publicCoursePath(shopSlug, slug)}
                </Link>
              </p>
            ) : (
              /*
               * The hidden course's public URL now answers 404 to anyone the edge cannot verify as
               * this shop's staff, which is the whole point of hiding it — so this is the only door
               * left to it, and it has to be here.
               */
              <p className="text-sm text-muted">
                {t("courses.edit.hiddenFromDivers")}{" "}
                <Link
                  href={shopPath(shopSlug, "courses", slug, "preview")}
                  className="font-medium text-primary hover:underline"
                >
                  {t("courses.edit.previewHidden")}
                </Link>
              </p>
            )
          }
        />
      </div>

      {noticeText ? <ShopNotice>{noticeText}</ShopNotice> : null}
      <StudentsBelowLevel
        students={page.studentsBelowLevel}
        shopSlug={shopSlug}
        locale={locale}
        timeZone={shop.timezone}
        t={t}
      />
      {templateUpdate ? (
        <CourseTemplateUpdatesPanel
          update={templateUpdate}
          labels={templateFieldLabels}
          preserveAction={preserveTemplateAction}
          replaceAction={replaceTemplateAction}
          t={t}
        />
      ) : null}
      {error ? (
        <FieldErrorFocus
          field={
            error.startsWith("spanish-") ? translationBoxId("course", course.id, "summary") : field
          }
        />
      ) : null}

      <div className="mt-6">
        <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={EDITOR_WORDS}>
          <UnsavedChangesGuard storageKey={`course-draft:${course.id}`}>
            <ConflictGuardedForm
              action={saveAction}
              conflictMessage={t("courses.edit.conflictMessage")}
              reloadLabel={t("courses.edit.conflictReload")}
              className="min-w-0"
            >
              <input type="hidden" name="expectedVersion" value={String(course.rowVersion)} />
              <div className="flex flex-col gap-6">
                <CoursePitchPricingSections
                  course={course}
                  pitch={openRef(pitch)}
                  pricing={openRef(pricing)}
                  currency={currency}
                  locale={locale}
                  t={t}
                  summaryTranslation={
                    summaryTranslation ? (
                      <div id="course-spanish" className="scroll-mt-24">
                        <SpanishBox
                          box={summaryTranslation}
                          canAssist={canAssist}
                          label={t("courses.edit.summarySpanishLabel")}
                          maxLength={200}
                        />
                      </div>
                    ) : undefined
                  }
                  summaryAssist={
                    canAssist ? (
                      <AssistFillButton
                        draft={draftCourseSummaryAction.bind(null, course.id)}
                        label={t("deskAssists.draft")}
                        pendingLabel={t("deskAssists.drafting")}
                        emptyLabel={t("deskAssists.nothing")}
                      />
                    ) : undefined
                  }
                />
                <CourseGlanceSection
                  course={course}
                  glance={openRef(glance)}
                  rentalItems={shop.rentalItems}
                  t={t}
                />
                <CourseDayByDaySection course={course} dayByDay={openRef(dayByDay)} />

                <DisclosureRowList>
                  <CoursePhotosSection course={course} photos={closedRef(photos)} t={t} />
                  <CourseEnrollSection
                    course={course}
                    enroll={closedRef(enroll)}
                    levelAge={levelAge}
                    t={t}
                  />
                  <CourseFeeCoversSection course={course} feeCovers={closedRef(feeCovers)} t={t} />
                  <LearningMaterialsSection
                    section={closedRef(materials)}
                    stored={course.learningMaterials}
                    storageKey={`course-draft:${course.id}`}
                    t={t}
                  />
                  <ElearningCodesSection
                    section={closedRef(codes)}
                    counts={page.elearningCodes}
                    t={t}
                  />
                  <CourseFaqSection course={course} faq={closedRef(faq)} />
                  <CourseFormsRequirement
                    {...formsPanel}
                    {...formsSection}
                    waiversPath={shopPath(shopSlug, "settings", "waivers")}
                    t={t}
                  />
                </DisclosureRowList>
              </div>

              <StickyFormActions className="mt-8">
                <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass()}>
                  {t("courses.edit.save")}
                </SubmitButton>
                <UnsavedChangesNote
                  unsavedLabel={t("courses.edit.unsavedChanges")}
                  restoredLabel={t("courses.edit.draftRestored")}
                  sections={noteSections.map((section) => ({
                    id: section.id,
                    unsavedSentence: t("courses.edit.unsavedInSection", { section: section.label }),
                  }))}
                  countSentences={noteSections.map((_, index) =>
                    t("courses.edit.unsavedInSections", { count: index + 1 }),
                  )}
                />
                <FormStatus tone="danger">{errorText}</FormStatus>
              </StickyFormActions>
            </ConflictGuardedForm>
          </UnsavedChangesGuard>
        </StaffIntlProvider>

        <form action={visibilityAction} className="mt-8 border-t border-border pt-6">
          <SubmitButton
            pendingLabel="…"
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {course.isActive ? t("courses.edit.hideFromCatalog") : t("courses.edit.showInCatalog")}
          </SubmitButton>
        </form>
      </div>
    </StaffPage>
  );
}
