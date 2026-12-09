import { z } from "zod";
import { getDb } from "@/db/client";
import { pendingHeldSend } from "@/db/messages/held-sends";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { nowMs } from "@/lib/time/clock";
import { ConditionsNoticeHold, type ConditionsNoticeSnapshot } from "./ConditionsNoticeHold";

/**
 * The conditions notice a save just held, read back from the `?held=` the save
 * redirected with: only a pending row of this shop, for this trip.
 */
export async function ConditionsNotice({
  shopId,
  tripId,
  heldId,
  t,
  locale,
}: {
  shopId: string;
  tripId: string;
  heldId: string | undefined;
  t: StaffTranslator;
  locale: string;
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
    copy: {
      locale,
      telling: t(
        going ? "shared.conditionsHold.tellingGoing" : "shared.conditionsHold.tellingHold",
      ),
      told: going
        ? {
            one: t.raw("shared.conditionsHold.toldGoingOne"),
            other: t.raw("shared.conditionsHold.toldGoingOther"),
          }
        : {
            one: t.raw("shared.conditionsHold.toldHoldOne"),
            other: t.raw("shared.conditionsHold.toldHoldOther"),
          },
      someMissed: {
        one: t.raw("shared.rescheduleHold.someMissedOne"),
        other: t.raw("shared.rescheduleHold.someMissedOther"),
      },
      notTold: t("shared.conditionsHold.notTold"),
      undo: t("shared.sendHold.undo"),
    },
  };
  return <ConditionsNoticeHold key={row.id} initial={initial} />;
}
