-- diveday:allow-destructive drop-constraint activity_events.activity_events_desk_is_staff: it compared the audience column dropped below; every line is a staff line; Aaron allowed this drop 2026-12-12; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "activity_events" DROP CONSTRAINT "activity_events_desk_is_staff";--> statement-breakpoint
-- diveday:allow-destructive drop-column activity_events.audience: no code reads or writes it after this change and every row held 'staff'; Aaron allowed this drop 2026-12-12; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "activity_events" DROP COLUMN "audience";--> statement-breakpoint
-- diveday:allow-destructive drop-type activity_audience: its only column is dropped in the statement above; Aaron allowed this drop 2026-12-12; pre-pilot, no users, H-20260815-no-legacy
DROP TYPE "activity_audience";
