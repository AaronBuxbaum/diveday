import { and, eq, inArray, or } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { busyOnLockWait } from "@/db/platform/lock-bounds";
import { people, personRoles, shops } from "@/db/schema";
import {
  type SeatDiverChannel,
  type SeatDiverRefusal,
  seatDiver,
} from "@/features/bookings/seat-diver";
import { findSimilarDivers } from "@/features/people/divers";
import { personNamesMatch } from "@/lib/people/person-name";
import { phoneForStorage } from "@/lib/people/phone";
import type { PastedPerson } from "./read";

/**
 * Each person is their own booking, not one party: a manifest lists passengers from many bookings, and a party would refuse everybody over one seat.
 * Nobody is refused for a name like somebody on file: the record when its email or number matches and the name agrees, otherwise a new person with namesakes offered.
 */

export const PASTE_NEW_PERSON = "new";

export type PasteCandidate = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  byContact: boolean;
};

export type PasteMatch = {
  candidates: PasteCandidate[];
  choice: string;
};

/** Contact matches first; shop scoped, live divers only. */
export async function matchPastedPeople(
  db: AppDb,
  shopId: string,
  pasted: readonly Pick<PastedPerson, "fullName" | "email" | "phone">[],
): Promise<PasteMatch[]> {
  const [shop] = await db
    .select({ country: shops.addressCountry })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  const stored = pasted.map((person) =>
    person.phone ? phoneForStorage(person.phone, shop?.country) : null,
  );
  const emails = [...new Set(pasted.flatMap((person) => (person.email ? [person.email] : [])))];
  const phones = [...new Set(stored.filter((phone): phone is string => Boolean(phone)))];
  const byContact =
    emails.length || phones.length
      ? await db
          .selectDistinct({
            id: people.id,
            fullName: people.fullName,
            email: people.email,
            phone: people.phone,
          })
          .from(people)
          .innerJoin(personRoles, eq(personRoles.personId, people.id))
          .where(
            and(
              eq(people.shopId, shopId),
              eq(personRoles.role, "diver"),
              or(
                emails.length ? inArray(people.email, emails) : undefined,
                phones.length ? inArray(people.phone, phones) : undefined,
              ),
            ),
          )
      : [];

  const matches: PasteMatch[] = [];
  // One at a time, so two hundred rows do not take every pooled connection.
  for (const [index, person] of pasted.entries()) {
    const phone = stored[index];
    const contact = byContact
      .filter(
        (row) =>
          (person.email !== undefined && row.email === person.email) ||
          (phone !== null && phone !== undefined && row.phone === phone),
      )
      .map((row) => ({ ...row, byContact: true }));
    const named = (await findSimilarDivers(db, shopId, person.fullName))
      .filter((diver) => !contact.some((row) => row.id === diver.id))
      .map((diver) => ({
        id: diver.id,
        fullName: diver.fullName,
        email: diver.email,
        phone: diver.phone,
        byContact: false,
      }));
    const sure = contact.find((row) => personNamesMatch(row.fullName, person.fullName));
    matches.push({ candidates: [...contact, ...named], choice: sure?.id ?? PASTE_NEW_PERSON });
  }
  return matches;
}

export type PastedSeatRequest = Pick<PastedPerson, "row" | "fullName" | "email" | "phone"> & {
  choice: string;
};

export type PastedSeatOutcome =
  | {
      ok: true;
      row: number;
      fullName: string;
      bookingId: string;
      reached: SeatDiverChannel[];
      /** Held until a staffer confirms it is them. */
      held: boolean;
    }
  | { ok: false; row: number; fullName: string; reason: SeatDiverRefusal | "busy" };

/**
 * Each through `seatDiver`; a refusal names its row and the next is still tried.
 * A chosen record must be one the preview could have offered, re-read here. Picked by name alone, a disagreeing name holds the seat; picked by contact, it lands released.
 */
export async function seatPastedList(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    actorPersonId: string;
    rows: readonly PastedSeatRequest[];
  },
): Promise<PastedSeatOutcome[]> {
  const picked = input.rows.filter((row) => row.choice !== PASTE_NEW_PERSON);
  const offered = await matchPastedPeople(db, input.shopId, picked);
  const outcomes: PastedSeatOutcome[] = [];
  for (const row of input.rows) {
    let diver: Parameters<typeof seatDiver>[1]["diver"];
    if (row.choice === PASTE_NEW_PERSON) {
      diver = { fullName: row.fullName, email: row.email, phone: row.phone };
    } else {
      const candidate = offered[picked.indexOf(row)]?.candidates.find(
        (option) => option.id === row.choice,
      );
      if (!candidate) {
        outcomes.push({
          ok: false,
          row: row.row,
          fullName: row.fullName,
          reason: "person_not_found",
        });
        continue;
      }
      diver = candidate.byContact
        ? { personId: candidate.id }
        : { personId: candidate.id, fromNameMatch: { typedName: row.fullName } };
    }
    const result = await seatDiver(db, {
      shopId: input.shopId,
      tripId: input.tripId,
      actorPersonId: input.actorPersonId,
      diver,
      entry: "roster",
      refusals: "specific",
      participantType: "diver",
    }).catch(busyOnLockWait);
    if (result === "busy") {
      outcomes.push({ ok: false, row: row.row, fullName: row.fullName, reason: "busy" });
    } else if (!result.ok) {
      outcomes.push({ ok: false, row: row.row, fullName: row.fullName, reason: result.reason });
    } else {
      outcomes.push({
        ok: true,
        row: row.row,
        fullName: result.personName,
        bookingId: result.bookingId,
        reached: result.reached,
        held: result.identityUnconfirmed,
      });
    }
  }
  return outcomes;
}
