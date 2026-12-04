CREATE TYPE "agency_check_verdict" AS ENUM('level_unconfirmed', 'limited_card', 'junior_under_15', 'namesake', 'no_record', 'several_records', 'unreadable');--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "agency_check_verdict" "agency_check_verdict";--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "agency_check_verdict_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "agency_check_verdict_by_person_id" uuid;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_agency_check_verdict_by_person_id_people_id_fkey" FOREIGN KEY ("agency_check_verdict_by_person_id") REFERENCES "people"("id");