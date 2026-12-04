import { eq } from "drizzle-orm";
import type { DepartureCallMoney } from "@/lib/notifications";
import type { SendSummary } from "./blowouts";
import type { AppDb } from "./client";
import type { DepartureCallTexter } from "./departure-call-texts";
import { recordNotificationDelivery } from "./notifications";
import { tripBlowoutDivers } from "./schema";

/**
 * Text one seat the call, once: a resume that re-walks the seat finds
 * `texted_at` set and sends nothing. The text is a delivery row of its own
 * (notifications-14), and `texted_at` is what the cascade surface reads.
 */
export async function textBlowoutSeat(
  db: AppDb,
  text: DepartureCallTexter,
  summary: SendSummary,
  seat: {
    shopId: string;
    bookingId: string;
    blowoutDiverId: string;
    phone: string | null;
    locale: string;
    trip: { title: string; startsAt: Date };
    url: string;
    money: DepartureCallMoney;
    now: Date;
  },
): Promise<boolean> {
  const [row] = await db
    .select({ textedAt: tripBlowoutDivers.textedAt })
    .from(tripBlowoutDivers)
    .where(eq(tripBlowoutDivers.id, seat.blowoutDiverId));
  if (row?.textedAt) return true;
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
    bookingId: seat.bookingId,
    kind: "trip_blowout",
    channel: result.channel,
    delivery: result.delivery,
  });
  if (result.delivery.status !== "sent") return false;
  await db
    .update(tripBlowoutDivers)
    .set({ textedAt: seat.now })
    .where(eq(tripBlowoutDivers.id, seat.blowoutDiverId));
  summary.texted += 1;
  return true;
}
