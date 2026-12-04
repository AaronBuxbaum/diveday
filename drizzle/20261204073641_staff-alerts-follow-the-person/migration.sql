-- diveday:allow-destructive delete-without-where push_subscriptions: per-trip opt-ins do not carry over (one device could hold a row per trip, which the per-shop unique index refuses) and the switch is turned on again once; pre-pilot, no users (H-20260815-no-legacy)
DELETE FROM "push_subscriptions";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint push_subscriptions.push_subscriptions_trip_id_trips_id_fkey: the foreign key goes with trip_id, which this release stops reading; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "push_subscriptions" DROP CONSTRAINT "push_subscriptions_trip_id_trips_id_fkey";--> statement-breakpoint
DROP INDEX "push_subscriptions_endpoint_trip_unique";--> statement-breakpoint
DROP INDEX "push_subscriptions_trip_pushed_idx";--> statement-breakpoint
DROP INDEX "push_subscriptions_created_at_idx";--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "confirmed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- diveday:allow-destructive drop-column push_subscriptions.trip_id: a device follows its person's departures now, derived from trip_assignments; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "push_subscriptions" DROP COLUMN "trip_id";--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_shop_endpoint_unique" ON "push_subscriptions" ("shop_id","endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_shop_person_idx" ON "push_subscriptions" ("shop_id","person_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_confirmed_at_idx" ON "push_subscriptions" ("confirmed_at");