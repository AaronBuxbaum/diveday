"use client";

import { useTranslations } from "next-intl";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";

/** Party size is a URL preference, not a reservation. */
export function SchedulePartySize({ value, submit }: { value: number | null; submit: () => void }) {
  const t = useTranslations("schedule.filters");
  return (
    <FieldGrid columns={1} className="min-w-40">
      <Field label={t("partySize")}>
        <select
          key={value ?? "any"}
          name="partySize"
          defaultValue={value ?? ""}
          onChange={submit}
          className={controlClass}
        >
          <option value="">{t("anyPartySize")}</option>
          {Array.from({ length: 8 }, (_, index) => index + 1).map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </select>
      </Field>
    </FieldGrid>
  );
}
