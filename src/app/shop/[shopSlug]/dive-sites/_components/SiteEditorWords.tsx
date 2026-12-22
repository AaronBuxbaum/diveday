import type { ReactNode } from "react";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { DiverLocale } from "@/i18n/settings";

export function SiteEditorWords({
  locale,
  timeZone,
  children,
}: {
  locale: DiverLocale;
  timeZone: string;
  children: ReactNode;
}) {
  return (
    <StaffIntlProvider
      locale={locale}
      timeZone={timeZone}
      namespaces={[
        "diveSites.form.route",
        "diveSites.form.landmarks",
        "diveSites.form.fieldGuide",
        "diveSites.form.optionalHint",
        "shared.imageInput",
        "deskAssists.translate.label",
        "deskAssists.translate.draft",
        "deskAssists.translate.stale",
        "deskAssists.drafting",
        "deskAssists.nothing",
      ]}
    >
      {children}
    </StaffIntlProvider>
  );
}
