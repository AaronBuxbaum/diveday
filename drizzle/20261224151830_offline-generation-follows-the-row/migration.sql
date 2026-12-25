-- A seat's and a meeting's offline generation (src/db/boarding/offline-generation.ts) names one
-- state of the row: a roll call mark a device saved applies only while the number still matches.
-- The database draws the next one, so no writer can forget. It assigns from OLD, so a statement
-- that also sets the column cannot stop it. A trip's schedule days are another table: their one
-- writer calls next_offline_generation itself.
CREATE FUNCTION "next_offline_generation"("current" integer) RETURNS integer LANGUAGE sql VOLATILE AS $$
  SELECT (("current"::bigint + 1 + floor(random() * 2147483646)::bigint) % 2147483647)::integer
$$;--> statement-breakpoint
CREATE FUNCTION "bookings_offline_generation_follows_the_seat"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."offline_assignment_generation" := next_offline_generation(OLD."offline_assignment_generation");
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "bookings_offline_generation_follows_the_seat" BEFORE UPDATE ON "bookings" FOR EACH ROW
  WHEN ((NEW."status", NEW."person_id", NEW."trip_id") IS DISTINCT FROM (OLD."status", OLD."person_id", OLD."trip_id"))
  EXECUTE FUNCTION "bookings_offline_generation_follows_the_seat"();--> statement-breakpoint
CREATE FUNCTION "trips_offline_generation_follows_the_meeting"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."offline_meeting_generation" := next_offline_generation(OLD."offline_meeting_generation");
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "trips_offline_generation_follows_the_meeting" BEFORE UPDATE ON "trips" FOR EACH ROW
  WHEN ((NEW."status", NEW."starts_at", NEW."ends_at", NEW."boat_id") IS DISTINCT FROM (OLD."status", OLD."starts_at", OLD."ends_at", OLD."boat_id"))
  EXECUTE FUNCTION "trips_offline_generation_follows_the_meeting"();