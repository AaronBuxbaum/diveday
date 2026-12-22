import { type RenderResult, render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { STAFF_MESSAGES } from "@/i18n/staff-messages";

const ALL_STAFF_FILES = Object.keys(
  STAFF_MESSAGES["en-US"],
) as (keyof (typeof STAFF_MESSAGES)["en-US"])[];

export function renderStaff(ui: ReactElement, locale = "en-US"): RenderResult {
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <StaffIntlProvider locale={locale} timeZone="America/New_York" namespaces={ALL_STAFF_FILES}>
        {children}
      </StaffIntlProvider>
    ),
  });
}
