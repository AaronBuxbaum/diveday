import { z } from "zod";
import { dateInterestsAskForCharter } from "@/db/bookings/interests";
import type { AppDb } from "@/db/client";

/**
 * The schedule builder's hand-off from Requests: the checked `interestId` boxes become departure
 * rows on the new departure (ADR 20261017-one-interest-with-a-scope).
 */
export function requestedInterestIds(formData: FormData): string[] {
  return formData
    .getAll("interestId")
    .filter((value): value is string => z.uuid().safeParse(value).success);
}

/**
 * A departure answering a private charter request is private (loop 5, row
 * 11): the boat is the group's, so it never goes on the public schedule.
 */
export async function requestsAskForCharter(
  db: AppDb,
  shopId: string,
  formData: FormData,
): Promise<boolean> {
  return dateInterestsAskForCharter(db, shopId, requestedInterestIds(formData));
}
