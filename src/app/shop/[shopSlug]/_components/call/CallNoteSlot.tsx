import { getDb } from "@/db/client";
import { assistsAvailable } from "@/features/ai/assists";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { readCallNoteAction } from "../../call-assist-actions";
import { CallNoteAssist } from "./CallNoteAssist";

/**
 * The Took-a-call form's scribble box (the `call-note` assist, ADR 20261018-claude-assists),
 * rendered only while the shop's assists are on, so a dark shop's form is exactly what it was.
 */
export async function CallNoteSlot({
  shop,
  locale,
}: {
  shop: { id: string; timezone: string };
  locale: string;
}) {
  if (!(await assistsAvailable(await getDb(), shop.id))) return null;
  return (
    <StaffIntlProvider
      locale={locale}
      timeZone={shop.timezone}
      namespaces={["assistsFront.callNote"]}
    >
      <CallNoteAssist read={readCallNoteAction} />
    </StaffIntlProvider>
  );
}
