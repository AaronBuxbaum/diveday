import { sql } from "drizzle-orm";
import { asDecimal, asOneOf, asText } from "@/db/platform/sql-values";
import { globalDiveSites, globalDiveSiteVersions } from "@/db/schema";
import { DIVE_SITE_DIFFICULTIES } from "@/lib/sites/dive-site-difficulty";

const briefing = globalDiveSiteVersions.briefing;

export const globalDiveSiteMapFields = {
  templateId: globalDiveSites.id,
  slug: globalDiveSites.slug,
  name: sql`${briefing}->>'name'`.mapWith(asText),
  locationName: sql`${briefing}->>'locationName'`.mapWith(asText).nullable(),
  latitude: sql`(${briefing}->>'forecastLatitude')::double precision`.mapWith(asDecimal),
  longitude: sql`(${briefing}->>'forecastLongitude')::double precision`.mapWith(asDecimal),
  description:
    sql`substring(coalesce(nullif(${briefing}->>'description', ''), ${briefing}->>'currentNote') from 1 for 360)`
      .mapWith(asText)
      .nullable(),
  difficultyLevel: sql`${briefing}->>'difficultyLevel'`
    .mapWith(asOneOf(DIVE_SITE_DIFFICULTIES))
    .nullable(),
  difficulty: sql`${briefing}->>'difficulty'`.mapWith(asText).nullable(),
  depthMinMeters: sql`(${briefing}->>'depthMinMeters')::double precision`
    .mapWith(asDecimal)
    .nullable(),
  maxDepthMeters: sql`(${briefing}->>'maxDepthMeters')::double precision`
    .mapWith(asDecimal)
    .nullable(),
  depthRange: sql`${briefing}->>'depthRange'`.mapWith(asText).nullable(),
};
