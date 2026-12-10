-- trips.revision is published as the calendar SEQUENCE (src/lib/trips/trip-revision.ts). A
-- departure whose starts_at moves without a bump leaves subscribed calendars on the old time
-- (issue #1165), so the database bumps it: no writer can forget. It assigns from OLD, so a
-- writer that also bumps for a changed site list in the same statement still moves it by one.
CREATE FUNCTION "trips_revision_follows_the_clock"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."starts_at" IS DISTINCT FROM OLD."starts_at" THEN
    NEW."revision" := OLD."revision" + 1;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "trips_revision_follows_the_clock" BEFORE UPDATE ON "trips" FOR EACH ROW EXECUTE FUNCTION "trips_revision_follows_the_clock"();
