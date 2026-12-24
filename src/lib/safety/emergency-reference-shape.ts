import { z } from "zod";

export const emergencyReferenceShape = z.strictObject({
  lines: z.array(z.strictObject({ label: z.string(), phone: z.string() })),
  vessel: z.string(),
  shoreContact: z.string(),
  plan: z.string(),
});
