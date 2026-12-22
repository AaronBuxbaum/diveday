import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { nowDate } from "@/lib/time/clock";
import { pickStaffMessages, type StaffMessagePath } from "./pick-staff-messages";
import { toDiverLocale } from "./settings";
import { staffMessagesFor } from "./staff-messages";

/**
 * Puts the named parts of the staff bundle, and nothing else, within reach of
 * `useStaffTranslations()` (ADR 20260811-staff-copy-provider): a file (`calendar`), a section
 * (`schedule.builder`) or one message (`words.busy.adding`). All of it is serialized into the page,
 * so name the smallest that covers the subtree; `pnpm check:intl-providers` refuses a short list.
 * Every config prop is explicit, for `DiverIntlProvider`'s reason.
 */
export function StaffIntlProvider({
  locale,
  timeZone,
  namespaces,
  children,
}: {
  locale: string;
  timeZone: string;
  namespaces: readonly StaffMessagePath[];
  children: ReactNode;
}) {
  const resolved = toDiverLocale(locale);
  return (
    <NextIntlClientProvider
      locale={resolved}
      messages={pickStaffMessages(staffMessagesFor(resolved), namespaces) as never}
      timeZone={timeZone}
      now={nowDate()}
      formats={{}}
    >
      {children}
    </NextIntlClientProvider>
  );
}
