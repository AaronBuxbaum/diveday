import { z } from "zod";

/** The board's "Copy" form: which departure, the new day and time, and whether its crew comes. */
export const duplicateSchema = z.object({
  tripId: z.uuid(),
  date: z.string(),
  startTime: z.string(),
  sameCrew: z.literal("on").optional(),
});
