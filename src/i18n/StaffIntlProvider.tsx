import type { ReactNode } from "react";
import { parseStaffWords } from "./parse-staff-words";
import { pickStaffMessages, type StaffMessagePath } from "./pick-staff-messages";
import { StaffWordsProvider } from "./StaffWordsProvider";
import { toDiverLocale } from "./settings";
import { staffMessagesFor } from "./staff-messages";

/**
 * Puts the named parts of the staff bundle, and nothing else, within reach of
 * `useStaffTranslations()` (ADR 20260811-staff-copy-provider): a file (`calendar`), a section
 * (`schedule.builder`) or one message (`words.busy.adding`). All of it is serialized into the page,
 * so name the smallest that covers the subtree; `pnpm check:repo intl-providers` refuses a short list.
 * The words travel already parsed (ADR 20261224-staff-words-parsed-on-the-server).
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
    <StaffWordsProvider
      locale={resolved}
      timeZone={timeZone}
      words={parseStaffWords(pickStaffMessages(staffMessagesFor(resolved), namespaces))}
    >
      {children}
    </StaffWordsProvider>
  );
}
