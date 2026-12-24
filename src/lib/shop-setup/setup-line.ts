import { z } from "zod";

/**
 * One proposal as it is stored and shown. `text` is what would be written
 * (the tagline, the phone, a departure's title, a policy); the other fields
 * are present for the kinds that need them.
 */
export const setupLineShape = z.strictObject({
  key: z.string(),
  kind: z.enum([
    "tagline",
    "description",
    "phone",
    "deskHours",
    "coursePrice",
    "departure",
    "policy",
  ]),
  text: z.string(),
  source: z.string(),
  status: z.enum(["open", "accepted", "dismissed"]),
  courseId: z.string().optional(),
  priceCents: z.number().int().optional(),
  startTime: z.string().optional(),
  opensMinute: z.number().int().optional(),
  closesMinute: z.number().int().optional(),
});

export type SetupLine = z.infer<typeof setupLineShape>;
/** What a line proposes, by the writer that would take it. */
export type SetupLineKind = SetupLine["kind"];
