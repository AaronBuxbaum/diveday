-- Accent-blind name search: "Jose" finds José and "Munoz" finds Muñoz. unaccent is a standard
-- Postgres contrib extension, available on Neon and loaded explicitly for PGlite
-- (src/db/client.ts). `unaccent(text)` is only STABLE, because its dictionary could be
-- reconfigured, so an index cannot be built on it; this wrapper names the dictionary and is
-- declared IMMUTABLE, which is what lets `people_full_name_trgm_idx` be built on its result.
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE OR REPLACE FUNCTION immutable_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;
