DROP INDEX "trip_blowout_divers_booking_unique";--> statement-breakpoint
DROP INDEX "trip_blowout_divers_blowout_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "trip_blowout_divers_blowout_booking_unique" ON "trip_blowout_divers" ("blowout_id","booking_id");--> statement-breakpoint
CREATE INDEX "trip_blowout_divers_booking_idx" ON "trip_blowout_divers" ("booking_id");