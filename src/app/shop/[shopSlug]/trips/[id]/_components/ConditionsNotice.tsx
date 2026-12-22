import { z } from "zod";
import { getDb } from "@/db/client";
import { pendingHeldSend } from "@/db/messages/held-sends";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { nowMs } from "@/lib/time/clock";
import { ConditionsNoticeHold, type ConditionsNoticeSnapshot } from "./ConditionsNoticeHold";

const CONDITIONS_WORDS = [
  "shared.conditionsHold",
  "shared.rescheduleHold.someMissed",
  "shared.sendHold.undo",
] as const;

/**
 * The conditions notice a save just held, read back from the `?held=` the save
 * redirected with: only a pending row of this shop, for this trip.
 */
export async function ConditionsNotice({
  shopId,
  tripId,
  heldId,
  locale,
  timeZone,
}: {
  shopId: string;
  tripId: string;
  heldId: string | undefined;
  locale: string;
  timeZone: string;
}) {
  const id = z.uuid().safeParse(heldId);
  if (!id.success) return null;
  const row = await pendingHeldSend(await getDb(), shopId, id.data);
  if (row?.payload.kind !== "conditions_notice" || row.payload.tripId !== tripId) return null;
  const going = row.payload.call === "going";
  const initial: ConditionsNoticeSnapshot = {
    ticket: {
      id: row.id,
      runAt: row.runAt.getTime(),
      holdMs: Math.max(0, row.runAt.getTime() - nowMs()),
    },
    going,
  };
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={CONDITIONS_WORDS}>
      <ConditionsNoticeHold key={row.id} initial={initial} />
    </StaffIntlProvider>
  );
}
