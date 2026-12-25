/**
 * The channels each just-seated party member's links went out on, carried to the "Party waivers" landing in one parameter so it can offer the QR code to the rest.
 * Booking ids and channel letters only, never a name or address: `<bookingId>.<letters>` per reached seat, comma-joined.
 */
import { MESSAGE_CHANNELS } from "@/lib/messages/channels";
import type { SeatDiverChannel } from "./seat-diver";

export type PartyChannel = SeatDiverChannel;

const LETTER: Readonly<Record<PartyChannel, string>> = { email: "e", sms: "s", whatsapp: "w" };
const ORDER: readonly PartyChannel[] = MESSAGE_CHANNELS;
const ENTRY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([esw]{1,3})$/u;

export function partyReachedParam(
  seats: readonly { bookingId: string; reached: readonly PartyChannel[] }[],
): string {
  return seats
    .filter((seat) => seat.reached.length > 0)
    .map(
      (seat) =>
        `${seat.bookingId}.${ORDER.filter((channel) => seat.reached.includes(channel))
          .map((channel) => LETTER[channel])
          .join("")}`,
    )
    .join(",");
}

/** Null with no parameter; malformed entries are skipped. */
export function readPartyReached(
  param: string | undefined,
): ReadonlyMap<string, PartyChannel[]> | null {
  if (param === undefined) return null;
  const reached = new Map<string, PartyChannel[]>();
  for (const entry of param.split(",")) {
    const match = ENTRY.exec(entry.trim().toLowerCase());
    if (!match?.[1] || !match[2]) continue;
    const letters = match[2];
    reached.set(
      match[1],
      ORDER.filter((channel) => letters.includes(LETTER[channel])),
    );
  }
  return reached;
}
