import { sql } from "drizzle-orm";
import { asBoolean } from "@/db/platform/sql-values";
import { tripReviews } from "@/db/schema";

export const reviewPublished = sql`${tripReviews.publishedAt} is not null`.mapWith(asBoolean);
