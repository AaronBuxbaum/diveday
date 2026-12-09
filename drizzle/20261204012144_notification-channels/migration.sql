CREATE TYPE "notification_channel" AS ENUM('email', 'sms', 'whatsapp');--> statement-breakpoint
ALTER TABLE "trip_blowout_divers" ADD COLUMN "texted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "channel" "notification_channel" DEFAULT 'email'::"notification_channel" NOT NULL;--> statement-breakpoint
DROP INDEX "notification_deliveries_once_only_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_once_only_unique" ON "notification_deliveries" ("booking_id","kind","channel") WHERE "kind" in ('booking_confirmation', 'trip_reminder_7d', 'trip_reminder_24h', 'trip_recap') and "superseded_at" is null;