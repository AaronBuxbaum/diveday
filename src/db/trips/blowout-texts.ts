import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { recordNotificationDelivery } from "@/db/messages/notifications";
import { tripBlowoutDivers } from "@/db/schema";
import type { DepartureCallMoney } from "@/lib/messages/notifications";
import type { SendSummary } from "./blowouts";
import type { DepartureCallTexter } from "./departure-call-texts";

/**
 * Text one seat the call, once: a resume that re-walks the seat finds
 * `texted_at` set and sends nothing. The text is a delivery row of its own
 * (notifications-14), and `texted_at` is what the cascade surface reads.
 * A seat that is not the shop's is texted nothing.
 */
export async function textBlowoutSeat(
  db: AppDb,
  text: DepartureCallTexter,
  summary: SendSummary,
  seat: {
    shopId: string;
    blowoutDiverId: string;
    phone: string | null;
    locale: string;
    trip: { title: string; startsAt: Date };
    url: string;
    money: DepartureCallMoney;
    now: Date;
  },
): Promise<boolean> {
  const mine = and(
    eq(tripBlowoutDivers.id, seat.blowoutDiverId),
    eq(tripBlowoutDivers.shopId, seat.shopId),
  );
  const [row] = await db
    .select({ bookingId: tripBlowoutDivers.bookingId, textedAt: tripBlowoutDivers.textedAt })
    .from(tripBlowoutDivers)
    .where(mine);
  if (!row) return false;
  if (row.textedAt) return true;
  const result = await text({
    phone: seat.phone,
    locale: seat.locale,
    tripTitle: seat.trip.title,
    startsAt: seat.trip.startsAt,
    url: seat.url,
    money: seat.money,
  });
  if (!result || result.delivery.status === "not_configured") return false;
  await recordNotificationDelivery(db, {
    shopId: seat.shopId,
    bookingId: row.bookingId,
    kind: "trip_blowout",
    channel: result.channel,
    delivery: result.delivery,
  });
  if (result.delivery.status !== "sent") return false;
  await db.update(tripBlowoutDivers).set({ textedAt: seat.now }).where(mine);
  summary.texted += 1;
  return true;
}
