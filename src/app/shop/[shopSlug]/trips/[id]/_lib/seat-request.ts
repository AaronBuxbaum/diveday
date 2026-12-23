import { dateRequestPartyOnDeparture } from "@/db/bookings/date-request-offer-bookings";
import { type DateInterestRow, listDateInterestsByIds } from "@/db/bookings/interest-dates";
import type { AppDb } from "@/db/client";
import { getBookableDiver, isSeatedOnTrip } from "@/features/people/divers";
import type { BookableDiver } from "@/lib/people/diver-choice-types";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * The date request a departure's add band was opened from (`?add=1&request=`, the Requests ledger's
 * "Create booking" once a boat is picked, or a party still being seated).
 */
export type SeatRequest = {
  row: DateInterestRow;
  /**
   * The diver on file who asked, offered as the band's one match when nothing was typed: picked by
   * id, so a namesake is never the one seated.
   */
  candidate: BookableDiver | null;
  /** The asker on file already holds a seat on this departure. */
  askerAboard: boolean;
  /** Seats the party already holds on this departure, and how many it asked for. */
  seated: number;
  partySize: number;
};

/** Read `?request=` for the band. */
export async function readSeatRequest(
  db: AppDb,
  {
    shopId,
    tripId,
    request,
    typed,
  }: { shopId: string; tripId: string; request: string | undefined; typed: string },
): Promise<SeatRequest | null | "gone" | "not_offered"> {
  if (request === undefined || request === "") return null;
  const id = uuidParam(request);
  if (!id) return "gone";
  const [row] = await listDateInterestsByIds(db, shopId, [id]);
  if (!row || row.closedAt) return "gone";
  const party = await dateRequestPartyOnDeparture(db, { shopId, tripId, requestId: row.id });
  if (!party) return "not_offered";
  const { partySize, seated } = party;
  if (seated >= partySize) return "gone";
  const candidate =
    row.personId && typed === ""
      ? await getBookableDiver(db, { shopId, tripId, personId: row.personId })
      : null;
  const askerAboard = Boolean(
    row.personId && (await isSeatedOnTrip(db, { shopId, tripId, personId: row.personId })),
  );
  return { row, candidate, askerAboard, seated, partySize };
}
