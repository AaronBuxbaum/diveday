import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { bookings, includingRemoved, peopleWithRemoved, shops } from "@/db/schema";
import type { RunningLateOutcome } from "@/features/boarding/running-late";
import {
  recipientLocale,
  replyKeywordSmsText,
  type SmsProvider,
  smsProviderFromEnvironment,
} from "@/lib/messages/notifications";

/**
 * **A LATE text is answered from the number it was sent to**, as WhatsApp
 * answers it: the diver is driving and wants to know someone saw it. The answer
 * goes only to the phone that texted, so it tells that phone nothing it did not
 * already hold. A LATE that matched no seat is left unanswered: on the shared
 * number nothing reaches a shop, so no sentence here could say who has it.
 */
export async function answerLateByText(
  db: AppDb,
  input: { phone: string; outcome: RunningLateOutcome },
  provider?: SmsProvider,
): Promise<"answered" | "silent"> {
  if (input.outcome.status === "closed") return "silent";
  const [seat] = await db
    .select({
      shopName: shops.name,
      timezone: shops.timezone,
      shopLocale: shops.defaultLocale,
      personLocale: peopleWithRemoved.locale,
    })
    .from(bookings)
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .where(eq(bookings.id, input.outcome.bookingId))
    .limit(1);
  if (!seat) return "silent";
  const sms = stopListedSmsProvider(db, provider ?? smsProviderFromEnvironment());
  const body = replyKeywordSmsText(
    {
      name: seat.shopName,
      timezone: seat.timezone,
      locale: recipientLocale(seat.personLocale, seat.shopLocale),
    },
    { code: "lateNoted" },
  );
  const sent = await sms.send({ to: input.phone, body });
  return sent.status === "sent" ? "answered" : "silent";
}
