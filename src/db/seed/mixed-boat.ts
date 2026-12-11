import { eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  peopleWithRemoved,
  personRoles,
  rentalFitProfiles,
  tripsWithDeleted,
  waiverRecords,
  type waiverTemplates,
} from "@/db/schema";
import { demoEmail } from "@/lib/messages/simulator-email";
import { nextCreatedAt } from "./clock";
import { paperRelease } from "./paper-release";

/**
 * **A snorkeler and a rider on today's reef boat** (ADR
 * 20261007-participant-types): the roster and roll-call badge, the head
 * count's split, the price per type on the public form, and a packing line
 * that asks for mask and fins and nothing else — all on the departure a demo
 * visitor opens first, rather than only behind the trouble-states opt-in.
 *
 * Two new people, Mara and Owen Quint, so no diver another seed or spec reads
 * changes type. Both signed their release like the rest of the boat, so
 * neither adds a readiness blocker; Mara rents mask and fins, and Owen rents
 * nothing, which is what riding along means.
 *
 * The departure's capacity in `trips.ts` already counts the two places
 * they take, so "3 spots left" still says the same thing.
 *
 * Adds only, and called late like the scenarios beside it, so nothing seeded
 * before it moves.
 */
const NOT_DIVING = [
  {
    fullName: "Mara Quint",
    label: "mara.quint",
    phone: "+13055550198",
    participantType: "snorkeler" as const,
    fins: { fin: "M", boot: "8" },
  },
  {
    fullName: "Owen Quint",
    label: "owen.quint",
    phone: "+13055550199",
    participantType: "rider" as const,
    fins: null,
  },
];

/** What the reef boat charges someone who is not diving. */
const DEMO_SNORKELER_PRICE_CENTS = 4500;
const DEMO_RIDER_PRICE_CENTS = 2500;

export async function seedMixedBoat(
  db: DbExecutor,
  shopId: string,
  ctx: {
    reef: typeof tripsWithDeleted.$inferSelect;
    waiverTemplate: typeof waiverTemplates.$inferSelect;
    /** The staffer who took the paper releases at the counter. */
    recordedById: string;
  },
): Promise<void> {
  const { reef, waiverTemplate, recordedById } = ctx;
  await db
    .update(tripsWithDeleted)
    .set({
      snorkelerPriceCents: DEMO_SNORKELER_PRICE_CENTS,
      riderPriceCents: DEMO_RIDER_PRICE_CENTS,
    })
    .where(eq(tripsWithDeleted.id, reef.id));

  for (const guest of NOT_DIVING) {
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId,
        fullName: guest.fullName,
        email: demoEmail(guest.label),
        phone: guest.phone,
        createdAt: nextCreatedAt(),
      })
      .returning();
    if (!person) throw new Error(`seed: ${guest.fullName} insert returned no row`);
    await db.insert(personRoles).values({ personId: person.id, role: "diver" as const });

    const [booking] = await db
      .insert(bookings)
      .values({
        shopId,
        tripId: reef.id,
        personId: person.id,
        status: "booked" as const,
        participantType: guest.participantType,
        bookedAs: guest.participantType,
        createdAt: nextCreatedAt(),
      })
      .returning();
    if (!booking) throw new Error(`seed: ${guest.fullName}'s booking insert returned no row`);

    const signedAt = nextCreatedAt();
    await db.insert(waiverRecords).values({
      shopId,
      bookingId: booking.id,
      personId: person.id,
      templateId: waiverTemplate.id,
      templateTitle: waiverTemplate.title,
      templateVersion: waiverTemplate.version,
      templateGeneration: waiverTemplate.materialGeneration,
      templateBody: waiverTemplate.body,
      // Unique per shop, like the upcoming waivers in `bookings.ts`.
      createdAt: signedAt,
      ...paperRelease(signedAt, recordedById, guest.fullName),
    });

    if (guest.fins) {
      await db.insert(rentalFitProfiles).values({
        shopId,
        personId: person.id,
        rentsBcd: false,
        rentsRegulator: false,
        rentsWetsuit: false,
        rentsMask: true,
        rentsFins: true,
        rentsWeights: false,
        finSize: guest.fins.fin,
        bootSize: guest.fins.boot,
        fitStatedAt: signedAt,
      });
    }
  }
}
