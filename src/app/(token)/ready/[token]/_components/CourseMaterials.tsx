import { tapTargetLinkClass } from "@/components/ui/button";
import { byPlace } from "@/components/ui/by-place";
import { SettledCheck } from "@/components/ui/SettledCheck";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { ReadyThreadData } from "@/features/boarding/ready-page";
import type { DiverTranslator } from "@/i18n/messages";
import { mailtoHref, telHref } from "@/lib/messages/contact-links";
import { isLearningMaterialLink } from "@/lib/training/courses";

/**
 * What a course asks a student to work through before day 1, on the thread (ADR
 * 20261008-course-learning-materials). Once the session has begun, "Before your first day" would be
 * wrong, so the heading becomes a plain "Course materials".
 */
export function CourseMaterials({
  data,
  contactEmail,
  contactPhone,
  t,
}: {
  data: Pick<
    ReadyThreadData,
    | "learningMaterials"
    | "elearningCode"
    | "elearningSold"
    | "courseMaterialsDone"
    | "courseStarted"
  >;
  contactEmail?: string | null;
  contactPhone?: string | null;
  t: DiverTranslator;
}) {
  const materials = data.learningMaterials;
  if (materials.length === 0 && !data.elearningCode) return null;
  return (
    <section aria-labelledby="course-materials-heading">
      <h2 id="course-materials-heading" className={SECTION_TITLE_CLASS}>
        {data.courseStarted
          ? t("ready.materialsHeadingStarted")
          : t("notifications.courseMaterials.heading")}
      </h2>
      {data.courseMaterialsDone ? (
        <p className="mt-2">
          <SettledCheck settled label={t("ready.materialsDone")} className="text-sm text-muted" />
        </p>
      ) : null}
      {data.elearningCode ? (
        <p className="mt-3 text-base">
          <span className="text-muted">{t("ready.elearningCode")}</span>{" "}
          <code className="select-all rounded bg-surface-sunken px-2 py-1 font-mono font-semibold">
            {data.elearningCode}
          </code>
        </p>
      ) : null}
      <ul className="mt-3 space-y-2">
        {byPlace(materials, (material) => (
          <li className="text-base">
            {material.url && isLearningMaterialLink(material.url) ? (
              <a
                href={material.url}
                target="_blank"
                rel="noreferrer"
                className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
              >
                {material.name}
              </a>
            ) : (
              <span className="font-medium">{material.name}</span>
            )}
            {material.note ? <span className="text-muted"> · {material.note}</span> : null}
          </li>
        ))}
      </ul>
      {data.elearningSold && !data.elearningCode && !data.courseMaterialsDone ? (
        <p className="mt-3 text-sm text-muted">
          {t("ready.materialsAccess")}
          {contactEmail || contactPhone ? (
            <>
              {" "}
              {contactEmail ? (
                <a
                  href={mailtoHref(contactEmail)}
                  className="inline-flex min-h-11 items-center font-medium text-primary hover:underline"
                >
                  {contactEmail}
                </a>
              ) : null}
              {contactEmail && contactPhone ? " · " : null}
              {contactPhone ? (
                <a
                  href={telHref(contactPhone)}
                  className="inline-flex min-h-11 items-center font-medium text-primary hover:underline"
                >
                  {contactPhone}
                </a>
              ) : null}
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
