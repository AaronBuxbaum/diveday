import { z } from "zod";
import { getDb } from "@/db/client";
import { pendingHeldSend } from "@/db/messages/held-sends";
import { heldRescheduleIsPlaceOnly } from "@/db/trips/trip-rescheduled";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { nowMs } from "@/lib/time/clock";
import { RescheduleHold, type RescheduleNoticeSnapshot } from "./RescheduleHold";

const RESCHEDULE_WORDS = ["shared.rescheduleHold", "shared.sendHold.undo"] as const;

/** The reschedule notice a move just held, read back from the `?held=` the move redirected with. */
export type RescheduleNoticeProps = {
  shopId: string;
  heldId: string | undefined;
  tell: string | undefined;
  /** On a trip page, the trip the hold must be for. */
  tripId?: string;
  locale: string;
  timeZone: string;
};

type RescheduleAsk = Omit<RescheduleNoticeProps, "locale" | "timeZone">;

/** Read the one pending row that can authorize a visible reschedule action. */
export async function resolveRescheduleNoticeSnapshot({
  shopId,
  heldId,
  tell,
  tripId,
}: RescheduleAsk): Promise<RescheduleNoticeSnapshot | null> {
  const id = z.uuid().safeParse(heldId);
  const count = z.coerce.number().int().min(1).max(500).safeParse(tell);
  if (!id.success || !count.success) return null;
  const db = await getDb();
  const row = await pendingHeldSend(db, shopId, id.data);
  if (row?.payload.kind === "trip_rescheduled" && (!tripId || row.payload.tripId === tripId)) {
    const placeOnly = await heldRescheduleIsPlaceOnly(db, shopId, row.payload);
    return {
      ticket: {
        id: row.id,
        runAt: row.runAt.getTime(),
        holdMs: Math.max(0, row.runAt.getTime() - nowMs()),
      },
      tripId: row.payload.tripId,
      placeOnly,
    };
  }
  return null;
}

export async function RescheduleNotice(props: RescheduleNoticeProps) {
  const initialNotice = await resolveRescheduleNoticeSnapshot(props);
  return (
    <StaffIntlProvider
      locale={props.locale}
      timeZone={props.timeZone}
      namespaces={RESCHEDULE_WORDS}
    >
      <RescheduleHold
        key={JSON.stringify([props.shopId, props.heldId, props.tripId ?? null])}
        initialNotice={initialNotice}
      />
    </StaffIntlProvider>
  );
}
