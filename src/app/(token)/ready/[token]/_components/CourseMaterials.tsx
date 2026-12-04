import { tapTargetLinkClass } from "@/components/ui/button";
import { SettledCheck } from "@/components/ui/SettledCheck";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { ReadyPageData } from "@/features/boarding/ready";
import type { DiverTranslator } from "@/i18n/messages";
import { mailtoHref, telHref } from "@/lib/messages/contact-links";
import { isLearningMaterialLink } from "@/lib/training/courses";

/**
 * What a course asks a student to work through before day 1, on the thread
 * (ADR 20261008-course-learning-materials). The same list the confirmation
 * email carried, so a diver who lost the email still has it here.
 *
 * Each link leaves with `rel="noreferrer"`: this page's URL is a bearer
 * capability, and a referrer header would hand it to the agency's site.
 *
 * Once the shop has marked the materials done the list stays, under one
 * settled line, because a diver may still want the links back. Once the
 * session has begun, "Before your first day" would be wrong, so the heading
 * becomes a plain "Course materials".
 */
export function CourseMaterials({
  data,
  contactEmail,
  contactPhone,
  t,
}: {
  data: Pick<
    ReadyPageData,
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
        {materials.map((material, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the shop's order is the identity; names may repeat.
          <li key={index} className="text-base">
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
