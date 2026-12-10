import { z } from "zod";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";

export const rentalFitSizeText = z
  .string()
  .trim()
  .max(RENTAL_FIT_TEXT_LIMITS.size)
  .brand<"RentalFitSizeText">();

export const rentalFitWeightPreferenceText = z
  .string()
  .trim()
  .max(RENTAL_FIT_TEXT_LIMITS.weightPreference)
  .brand<"RentalFitWeightPreferenceText">();

export type RentalFitSizeText = z.infer<typeof rentalFitSizeText>;
export type RentalFitWeightPreferenceText = z.infer<typeof rentalFitWeightPreferenceText>;

export const rentalFitTextFields = {
  bcdSize: rentalFitSizeText.optional(),
  wetsuitSize: rentalFitSizeText.optional(),
  drysuitSize: rentalFitSizeText.optional(),
  hoodSize: rentalFitSizeText.optional(),
  gloveSize: rentalFitSizeText.optional(),
  bootSize: rentalFitSizeText.optional(),
  finSize: rentalFitSizeText.optional(),
  weightPreference: rentalFitWeightPreferenceText.optional(),
};
