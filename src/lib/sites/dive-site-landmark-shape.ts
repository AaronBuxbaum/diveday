import { z } from "zod";
import { DIVE_SITE_LANDMARK_KINDS } from "./dive-site-landmarks";

export const diveSiteLandmark = z.strictObject({
  name: z.string(),
  kind: z.enum(DIVE_SITE_LANDMARK_KINDS),
  note: z.string(),
  photoUrl: z.string().optional(),
});
