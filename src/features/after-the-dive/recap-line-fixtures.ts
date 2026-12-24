import { z } from "zod";
import { fieldOf } from "@/lib/platform/unknown-value";

const FixtureLog = z.object({
  sites: z
    .array(
      z.object({
        placeholder: z.string(),
        sightings: z.array(z.object({ species: z.string(), count: z.string() })).optional(),
      }),
    )
    .optional(),
});

/** The browser fleet's canned answer (`e2e-fixtures.ts`), drawn from the log it was sent. */
export function recapLineFixture(request: { messages: unknown }): unknown {
  const [message]: unknown[] = Array.isArray(request.messages) ? request.messages : [];
  const log = FixtureLog.parse(JSON.parse(String(fieldOf(message, "content") ?? "{}")));
  const site = log.sites?.[0];
  const sighting = site?.sightings?.[0];
  if (!site || !sighting) return { text: "Back on the boat with the whole crew." };
  return { text: `${sighting.count} ${sighting.species} at ${site.placeholder} today.` };
}
