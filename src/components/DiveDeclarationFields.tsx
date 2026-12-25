"use client";

import { useTranslations } from "next-intl";
import { controlClass, Field } from "@/components/ui/form";
import { InfoHint } from "@/components/ui/InfoHint";
import { Select } from "@/components/ui/Select";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import { NO_CERTIFICATION_ANSWER } from "@/lib/certifications/certification-options";

/** The optional certification-level question used by the public deal list. */
export function DiveCertificationField() {
  const t = useTranslations();

  return (
    <Field
      label={t("common.certification.level")}
      hint={t("common.optional")}
      aside={
        <InfoHint
          label={t("common.certification.levelInfoLabel")}
          detail={t("common.certification.levelDescription")}
        />
      }
    >
      <Select name="certificationLevel" defaultValue="" className={controlClass}>
        <option value="">{t("common.certification.levelUnsaid")}</option>
        <option value={NO_CERTIFICATION_ANSWER}>{t("common.certification.levelNone")}</option>
        {CERTIFICATION_LEVELS.map((value) => (
          <option key={value} value={value}>
            {t(`course.certificationLevels.${value}`)}
          </option>
        ))}
      </Select>
    </Field>
  );
}
