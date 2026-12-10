import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { RentalFitInput } from "@/db/gear/rental-fit";
import { rentalFitSizeText, rentalFitWeightPreferenceText } from "./rental-fit-text";
import { RENTAL_FIT_TEXT_LIMITS } from "./rentals";

type FitText = Pick<
  RentalFitInput,
  | "bcdSize"
  | "wetsuitSize"
  | "drysuitSize"
  | "hoodSize"
  | "gloveSize"
  | "bootSize"
  | "finSize"
  | "weightPreference"
>;

describe("rental-fit text", () => {
  it("parses a value within the cap and trims it", () => {
    expect(rentalFitSizeText.parse(" M ")).toBe("M");
    expect(rentalFitWeightPreferenceText.parse("12 lb")).toBe("12 lb");
  });

  it("refuses a value over the cap every writer shares", () => {
    expect(rentalFitSizeText.safeParse("x".repeat(RENTAL_FIT_TEXT_LIMITS.size + 1)).success).toBe(
      false,
    );
    expect(
      rentalFitWeightPreferenceText.safeParse(
        "x".repeat(RENTAL_FIT_TEXT_LIMITS.weightPreference + 1),
      ).success,
    ).toBe(false);
  });

  it("refuses an unbounded string at the writer's door, mixed or not", () => {
    const unbounded = z.object({ finSize: z.string() }).parse({ finSize: "M" });
    const typed = "M" as string;
    const fit: FitText[] = [
      // @ts-expect-error an unbounded zod field cannot reach recordRentalFit
      { finSize: unbounded.finSize },
      // @ts-expect-error a literal is not a parsed size
      { bcdSize: "M" },
      // @ts-expect-error a literal mixed with a runtime string is still not a parsed size
      { bootSize: `${typed} wide` },
      // @ts-expect-error a size is not a weight preference
      { weightPreference: rentalFitSizeText.parse("M") },
      { wetsuitSize: rentalFitSizeText.parse("M") },
    ];
    expect(fit).toHaveLength(5);
  });
});
