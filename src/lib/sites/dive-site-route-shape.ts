import { z } from "zod";

export const routePoint = z.strictObject({ x: z.number(), y: z.number() });
