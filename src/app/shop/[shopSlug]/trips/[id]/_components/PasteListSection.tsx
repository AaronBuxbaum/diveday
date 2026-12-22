import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { SummaryCaret } from "@/components/ui/disclosure";
import { PASTE_CHOICE_FIELD, PASTE_LIST_MAX_ROWS } from "@/features/bookings/paste-list";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import type { PasteListState } from "../paste-list-actions";
import { PasteListPanel } from "./PasteListPanel";

/** The `#` a link can open "Paste a list" with. */
const PASTE_A_LIST_ID = "paste-a-list";

const PASTE_WORDS = ["trips.pasteList", "words.busy.adding"] as const;

/**
 * **"Paste a list"** under the add band's search ("Try it Saturday", item 1):
 * closed until asked for, since most adds are one person at the counter.
 */
export function PasteListSection({
  action,
  locale,
  timeZone,
}: {
  action: (state: PasteListState | undefined, formData: FormData) => Promise<PasteListState>;
  locale: string;
  timeZone: string;
}) {
  const t = staffTranslator(locale);
  return (
    <AutoOpenDetails
      id={PASTE_A_LIST_ID}
      openOnHash={PASTE_A_LIST_ID}
      className="group/paste scroll-mt-24 rounded-lg border border-border bg-surface"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 font-medium focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
        <SummaryCaret className="group-open/paste:rotate-90" />
        {t("trips.pasteList.heading")}
      </summary>
      <div className="px-3 pt-1 pb-4">
        <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={PASTE_WORDS}>
          <PasteListPanel
            action={action}
            choiceField={PASTE_CHOICE_FIELD}
            maxRows={PASTE_LIST_MAX_ROWS}
          />
        </StaffIntlProvider>
      </div>
    </AutoOpenDetails>
  );
}
