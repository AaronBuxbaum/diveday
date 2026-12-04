DROP INDEX "people_full_name_trgm_idx";--> statement-breakpoint
CREATE INDEX "people_full_name_trgm_idx" ON "people" USING gin (immutable_unaccent("full_name") gin_trgm_ops);