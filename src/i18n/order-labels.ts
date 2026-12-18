import type { OrderCollection } from "@/db/schema";
import type { StaffTranslator } from "./staff-messages";

type CounterCollection = Exclude<OrderCollection, "stripe_invoice">;

/**
 * Formats the recorded collection method and date. Room charges also include
 * the order's room and optional hotel.
 */
export function paidAtCounterLine(
  t: StaffTranslator,
  input: {
    collection: CounterCollection;
    date: string;
    roomNumber?: string | null;
    roomHotel?: string | null;
  },
): string {
  if (input.collection === "local_invoice") return t("orders.collection.local_invoice");
  if (input.collection === "room_charge") {
    const room = input.roomNumber ?? "";
    return input.roomHotel
      ? t("orders.detail.paidAtCounter.room_charge_hotel", {
          room,
          hotel: input.roomHotel,
          date: input.date,
        })
      : t("orders.detail.paidAtCounter.room_charge", { room, date: input.date });
  }
  return t(`orders.detail.paidAtCounter.${input.collection}`, { date: input.date });
}
