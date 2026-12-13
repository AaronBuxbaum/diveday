import { and, eq } from "drizzle-orm";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { includingRemoved, peopleWithRemoved } from "@/db/schema";
import {
  rentalFitSizeText as fitSize,
  rentalFitWeightPreferenceText as fitWeight,
} from "@/lib/gear/rental-fit-text";

export async function bookVisitor(db: AppDb, shopId: string, tripId: string, fullName: string) {
  const email = `${fullName.toLowerCase().replace(/\s+/g, ".")}@example.com`;
  const outcome = await createBooking(db, { actor: "staff", shopId, tripId, fullName, email });
  if (!outcome.ok) throw new Error("expected booking to succeed");
  const [diver] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.email, email)))
    .limit(1);
  if (!diver) throw new Error("diver missing");
  return { bookingId: outcome.bookingId, personId: diver.id };
}

export function baseFitInput(shopId: string, personId: string) {
  return {
    shopId,
    personId,
    rentsBcd: true,
    rentsRegulator: false,
    rentsWetsuit: true,
    rentsMask: false,
    rentsFins: true,
    rentsWeights: true,
    rentsDiveComputer: false,
    rentsGopro: false,
    rentsDrysuit: false,
    rentsHood: false,
    rentsGloves: false,
    rentsTorch: false,
    rentsSmb: false,
    bcdSize: fitSize.parse("M"),
    wetsuitSize: fitSize.parse("3 mm / M"),
    bootSize: fitSize.parse("9"),
    finSize: fitSize.parse("M"),
    weightPreference: fitWeight.parse("12 lbs"),
  };
}
