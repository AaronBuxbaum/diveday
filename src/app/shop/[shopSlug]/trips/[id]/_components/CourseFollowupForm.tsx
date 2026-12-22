"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import type { CourseFollowupResult } from "@/features/training/course-pulse";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

export function CourseFollowupForm({
  action,
  revision,
  intent,
  name,
}: {
  action: (previous: CourseFollowupResult | null, form: FormData) => Promise<CourseFollowupResult>;
  revision: number;
  intent: "claim" | "release";
  name: string;
}) {
  const [result, submit] = useActionState(action, null);
  const t = useStaffTranslations();
  return (
    <form action={submit}>
      <input type="hidden" name="expectedRevision" value={revision} />
      <input type="hidden" name="intent" value={intent} />
      <SubmitButton
        className={buttonClass({ variant: "ghost", size: "sm" })}
        pendingLabel={t("words.busy.saving")}
        ariaLabel={t(
          intent === "release"
            ? "trips.coursePulse.followup.releaseFor"
            : "trips.coursePulse.followup.takeFor",
          { name },
        )}
      >
        {t(
          intent === "release"
            ? "trips.coursePulse.followup.release"
            : "trips.coursePulse.followup.take",
        )}
      </SubmitButton>
      {result && !result.ok ? (
        <FormStatus tone="danger">{t(`trips.coursePulse.followup.${result.reason}`)}</FormStatus>
      ) : null}
    </form>
  );
}
