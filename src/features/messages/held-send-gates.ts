import { canPersonActOnKind } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import type { ActionGate } from "@/features/platform/server-action";

const seatWanted = (db: AppDb, shopId: string, personId: string) =>
  canPersonActOnKind(db, shopId, personId, "seat_wanted");

const onToday = (allow: ActionGate["allow"]): ActionGate => ({ allow, refusal: { landing: [] } });

/** The gates a held send stands behind, asked again by its Undo and by an early release. */
export const HELD_SEND_GATES = {
  tellThem: onToday("configureTrips"),
  discount: onToday("managePaymentSettings"),
  seatOffer: onToday(seatWanted),
};
