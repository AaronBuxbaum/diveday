import { z } from "zod";
import { RENTABLE_ITEMS } from "./rentals";

export const rentalPricingShape = z.strictObject({
  setCents: z.number().nullable(),
  perItemCents: z.partialRecord(z.enum(RENTABLE_ITEMS.map((item) => item.kind)), z.number()),
  nitroxCents: z.number().nullable(),
});
