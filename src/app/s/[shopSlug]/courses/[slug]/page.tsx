import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { submitInquiryAction } from "@/app/actions/inquiry";
import { SHOP_MAIN_CLASS } from "@/app/s/[shopSlug]/_components/shop-main";
import { DateRequestForm } from "@/components/DateRequestForm";
import { JsonLd } from "@/components/JsonLd";
import { JumpNav } from "@/components/JumpNav";
import { PhoneFootBar } from "@/components/PhoneFootBar";
import { auth } from "@/db/accounts/auth";
import { type AppDb, getDb } from "@/db/client";
import { withTranslatedFields } from "@/db/shop-setup/shop-text-translations";
import { listUpcomingSessionsForCourse } from "@/db/trips/trips";
import { isLiveShopStaff } from "@/features/accounts/session";
import { getShopReviewAggregate } from "@/features/after-the-dive/reviews";
import { diverCrewsWithAway } from "@/features/crew-and-boats/crew-away-diver";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { assignedPublicStaffProfiles } from "@/features/public-site/public-staff-profiles";
import {
  withLocalizedOpenWaterTemplateCopy,
  withLocalizedTemplateCopy,
} from "@/features/training/course-template-localization";
import { getCourseBySlug } from "@/features/training/courses";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { dateRequestCopy } from "@/i18n/date-request-copy";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestTranslator } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { courseDepthFormat } from "@/i18n/unit-labels";
import { publicAppUrl } from "@/lib/messages/notifications";
import { toShopCurrency } from "@/lib/money/money";
import {
  publicCourseMedicalQuestionsPath,
  publicCoursePath,
  publicSchedulePath,
} from "@/lib/public-site/public-routes";
import { openGraphSite, shopSearchListingRobots } from "@/lib/public-site/site-metadata";
import { coursePageJsonLd } from "@/lib/public-site/structured-data";
import { nowDate } from "@/lib/time/clock";
import {
  courseTotalCents,
  resolveCourseContentDepths,
  resolveCourseDepths,
} from "@/lib/training/courses";
import { PublicStaffProfiles } from "../../_components/PublicStaffProfiles";
import { CourseAdmission, CourseHero, courseHeroDate } from "./_components/CourseHero";
import { CoursePaperSheet } from "./_components/CoursePaperSheet";
import {
  CourseFaqs,
  CourseGallery,
  CourseIncludes,
  CourseOverview,
  CourseSchedule,
} from "./_components/CourseSections";
import { CourseSessions, courseFootBar } from "./_components/CourseSessions";

// `instant = true`: this route has a real static shell. See ADR 20260804-instant-navigation.
export const instant = true;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shopSlug: string; slug: string }>;
}): Promise<Metadata> {
  const { shopSlug, slug } = await params;
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  const course = shop ? await getCourseBySlug(db, shop.id, slug) : null;
  if (!course) return { title: "Course — DiveDay" };
  // A hidden course 404s in the page body for anyone but this shop's own live staff (`staffView`
  // below) — metadata must refuse it the same way, since Next resolves `generateMetadata`
  // independently of that later `notFound()` and would otherwise leak the title/summary into the
  // anonymous <head>.
  const session = await auth();
  const staffView = shop ? await isLiveShopStaff(db, shop.id, session) : false;
  if (!course.isActive && !staffView) return { title: "Course — DiveDay" };
  const canonical = shop ? publicCoursePath(shop.slug, course.slug) : undefined;
  const title = `${course.title} — ${shop?.name ?? "DiveDay"}`;
  // `description` is the internal staff-picker blurb (schema comment on `courses.description`),
  // never diver-facing — falling back to it here would leak it into a public <meta> tag.
  const description = course.summary
    ? resolveCourseDepths(
        course.summary,
        courseDepthFormat(diverTranslator(shop?.defaultLocale), shop?.depthUnit ?? "meters"),
      )
    : undefined;
  return {
    title,
    description,
    alternates: canonical ? { canonical } : undefined,
    robots: shop ? shopSearchListingRobots(shop) : undefined,
    openGraph: { ...openGraphSite, title, description, url: canonical },
  };
}

type Shop = NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;
type StoredCourse = NonNullable<Awaited<ReturnType<typeof getCourseBySlug>>>;

async function courseSessions(db: AppDb, shop: Shop, courseId: string) {
  const scheduled = await listUpcomingSessionsForCourse(db, shop.id, courseId);
  // Who leads each date, named on its row in the same terms the session's own page uses: only
  // instructors who agreed to be named, and nobody away on its days.
  const crews = await diverCrewsWithAway(db, shop.id, scheduled, shop.timezone);
  const sessions = scheduled.map((run) => ({
    ...run,
    instructors: (crews.get(run.id) ?? [])
      .filter((member) => member.tripRole === "instructor" && !member.away)
      .map((member) => member.firstName),
  }));
  return { scheduled, sessions };
}

/**
 * Every `{depth18}` in the shop's own prose becomes "18 meters" or "60 feet" here, once, before
 * anything reads a field — a component that reached past this for `stored.overview` would be
 * publishing the raw marker.
 */
async function courseInReadersWords(
  db: AppDb,
  shop: Shop,
  stored: StoredCourse,
  locale: DiverLocale,
  t: DiverTranslator,
) {
  const openWater =
    locale === "es-ES"
      ? withLocalizedOpenWaterTemplateCopy(stored, {
          certificationFees: t("course.templateCopy.openWaterCertificationFees"),
          elearningQuestion: t("course.templateCopy.openWaterElearningQuestion"),
          elearningAnswer: t("course.templateCopy.openWaterElearningAnswer"),
        })
      : stored;
  const resolved = resolveCourseContentDepths(
    withLocalizedTemplateCopy(openWater, locale),
    courseDepthFormat(t, shop.depthUnit),
  );
  // The shop's own Spanish summary for a reader in Spanish (`shop-translate`).
  return withTranslatedFields(db, {
    shop,
    locale,
    kind: "course",
    row: resolved,
    fields: ["summary"],
  });
}

type ReadersCourse = Awaited<ReturnType<typeof courseInReadersWords>>;

/**
 * The one way down a long page (the same grammar Settings and the diver
 * record wear) — only the sections this course actually renders, in page
 * order, so a half-written page never promises an anchor with nothing at it.
 */
function courseJumpItems(course: ReadersCourse, t: DiverTranslator) {
  return [
    course.overview?.trim() ? { id: "about", label: t("course.jumpAbout") } : null,
    course.scheduleDays.length > 0 || course.groupSizeText
      ? { id: "how-it-runs", label: t("course.jumpSchedule") }
      : null,
    course.includes.length > 0 || course.excludes.length > 0
      ? { id: "included", label: t("course.jumpIncluded") }
      : null,
    { id: "dates", label: t("course.jumpDates") },
    course.faqs.length > 0 ? { id: "faqs", label: t("course.jumpQuestions") } : null,
    { id: "get-in-touch", label: t("course.jumpContact") },
  ].filter((item) => item !== null);
}

/**
 * A hidden course is a staff preview, not a public document — emitting a
 * Course graph for a page divers cannot reach would advertise something that
 * isn't on sale (docs ADR 20260729-booking-page-structured-data).
 */
async function courseStructuredData(db: AppDb, shop: Shop, course: ReadersCourse) {
  if (!course.isActive) return null;
  return coursePageJsonLd(
    shop,
    {
      slug: course.slug,
      title: course.title,
      agency: course.agency,
      summary: course.summary,
      priceCents: courseTotalCents(course),
      durationText: course.durationText,
    },
    publicAppUrl(),
    shop.reviewsEnabled ? await getShopReviewAggregate(db, shop.id) : null,
  );
}

/** What a staffer previewing a hidden course reads above it. */
function HiddenCourseNote({ editHref, t }: { editHref: string; t: DiverTranslator }) {
  return (
    <p
      role="status"
      className="mb-6 rounded-inset border border-warning/25 bg-warning/10 px-4 py-3 text-sm font-medium"
    >
      {t("course.hidden")}{" "}
      <Link href={editHref} className="font-semibold text-primary hover:underline">
        {t("course.backToEditing")}
      </Link>
    </p>
  );
}

function AskAnotherDate({
  shop,
  slug,
  locale,
  t,
}: {
  shop: Shop;
  slug: string;
  locale: DiverLocale;
  t: DiverTranslator;
}) {
  return (
    <div className="mt-4">
      <DiverIntlProvider
        locale={locale}
        timeZone={shop.timezone}
        namespaces={["inquiry", "common", "course"]}
      >
        <DateRequestForm
          submitRequest={submitInquiryAction.bind(null, shop.slug, slug)}
          collapsible
          contactEmail={shop.contactEmail}
          contactPhone={shop.contactPhone}
          copy={{ ...dateRequestCopy(t, "course"), heading: t("course.askAnotherDate") }}
        />
      </DiverIntlProvider>
    </div>
  );
}

/** The public course page, ungated like everything under /s/. */
export default async function CoursePage({
  params,
}: {
  params: Promise<{ shopSlug: string; slug: string }>;
}) {
  await connection(); // session dates are live data — render per request
  const { shopSlug, slug } = await params;
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) notFound();
  if (!shop.coursesEnabled) redirect(publicSchedulePath(shopSlug));
  const stored = await getCourseBySlug(db, shop.id, slug);
  if (!stored) notFound();

  // A hidden course is invisible to the public, but its own live staff need to preview it — that is
  // what the editor's Preview button opens.
  const session = await auth();
  const staffView = await isLiveShopStaff(db, shop.id, session);
  if (!stored.isActive && !staffView) notFound();

  const { scheduled, sessions } = await courseSessions(db, shop, stored.id);
  const { locale, t } = await requestTranslator(shop.defaultLocale);
  const course = await courseInReadersWords(db, shop, stored, locale, t);

  const certificationRequired = course.minimumCertificationLevel
    ? t("course.certificationOrHigher", {
        level: t(`course.certificationLevels.${course.minimumCertificationLevel}`),
      })
    : t("course.noCertification");
  // Logistics only.
  const facts = [
    course.durationText ? { label: t("course.duration"), value: course.durationText } : null,
  ].filter((fact) => fact !== null);
  // Requests are retained for staff even when the shop has no email for a nudge.
  const inquiryHref = "#get-in-touch";

  const jumpItems = courseJumpItems(course, t);

  // The phone's one persistent door (UX audit #8).
  const footBar = courseFootBar(sessions, inquiryHref, t, shop.waitlistEnabled);

  const structuredData = await courseStructuredData(db, shop, course);

  const totalCents = courseTotalCents(course);
  const currency = toShopCurrency(shop.currency);
  const admission = (
    <CourseAdmission
      certificationRequired={certificationRequired}
      minimumAge={course.minimumAge}
      shopNote={course.prerequisiteNote}
      medicalQuestionsHref={publicCourseMedicalQuestionsPath(shop.slug, course.slug)}
      t={t}
    />
  );
  // On paper a link goes nowhere, so the sheet reads the same facts without it.
  const admissionOnPaper = (
    <CourseAdmission
      certificationRequired={certificationRequired}
      minimumAge={course.minimumAge}
      shopNote={course.prerequisiteNote}
      t={t}
    />
  );

  return (
    <main className={SHOP_MAIN_CLASS}>
      <CoursePaperSheet
        shop={shop}
        shopSlug={shopSlug}
        course={course}
        totalCents={totalCents}
        currency={currency}
        facts={facts}
        admission={admissionOnPaper}
        sessions={sessions}
        locale={locale}
        t={t}
        now={nowDate()}
      />
      {structuredData ? <JsonLd data={structuredData} /> : null}
      {course.isActive ? null : (
        <HiddenCourseNote editHref={`/shop/${shopSlug}/courses/${slug}/edit`} t={t} />
      )}
      <CourseHero
        course={course}
        totalCents={totalCents}
        currency={currency}
        locale={locale}
        t={t}
        facts={facts}
        inquiryHref={inquiryHref}
        nextDate={courseHeroDate({ sessions, shopSlug, shop, locale, t })}
        admission={admission}
      />
      {jumpItems.length > 1 ? (
        <JumpNav ariaLabel={t("course.onThisPage")} items={jumpItems} className="mt-10" />
      ) : null}
      <CourseOverview overview={course.overview} t={t} />
      <CourseGallery photos={course.galleryPhotos} title={course.title} t={t} />
      <CourseSchedule
        days={course.scheduleDays}
        groupSize={course.groupSizeText}
        locale={locale}
        t={t}
      />
      <PublicStaffProfiles
        profiles={await assignedPublicStaffProfiles(db, shop.id, scheduled, shop.timezone, true)}
        locale={locale}
      />
      <CourseIncludes includes={course.includes} excludes={course.excludes} t={t} />
      <CourseSessions
        sessions={sessions}
        waitlistOn={shop.waitlistEnabled}
        shopSlug={shopSlug}
        timezone={shop.timezone}
        locale={locale}
        inquiryHref={inquiryHref}
        t={t}
      />
      <AskAnotherDate shop={shop} slug={slug} locale={locale} t={t} />
      <CourseFaqs faqs={course.faqs} t={t} />

      {footBar ? <PhoneFootBar href={footBar.href}>{footBar.label}</PhoneFootBar> : null}
    </main>
  );
}
