-- diveday:allow-destructive drop-constraint capabilities.capabilities_subject_by_purpose: rebuilt in the same statement with the group-list purposes added, a superset that every existing row already meets; pre-pilot, no users (H-20260815-no-legacy)
-- diveday:allow-destructive drop-constraint capabilities.capabilities_scope_by_purpose: rebuilt in the same statement with the group-list purposes added, a superset that every existing row already meets; pre-pilot, no users (H-20260815-no-legacy)
-- diveday:allow-destructive drop-constraint capabilities.capabilities_expiry_by_purpose: rebuilt in the same statement with the group-list purposes added, a superset that every existing row already meets; pre-pilot, no users (H-20260815-no-legacy)
-- diveday:allow-destructive drop-constraint capabilities.capabilities_accessed_only_when_reusable: rebuilt in the same statement with the group-list purposes added, a superset that every existing row already meets; pre-pilot, no users (H-20260815-no-legacy)
ALTER TYPE "capability_purpose" ADD VALUE 'group_leader';--> statement-breakpoint
ALTER TYPE "capability_purpose" ADD VALUE 'group_join';--> statement-breakpoint
ALTER TYPE "capability_purpose" ADD VALUE 'group_diver';--> statement-breakpoint
ALTER TYPE "capability_purpose" ADD VALUE 'group_boat';--> statement-breakpoint
CREATE TABLE "group_list_divers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"group_list_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"email" text NOT NULL,
	"added_by_leader" boolean DEFAULT false NOT NULL,
	"answered_at" timestamp with time zone,
	"card_agency" "certification_agency",
	"card_level" "certification_level",
	"card_number" text,
	"nitrox" boolean,
	"last_dive_month" date,
	"rents" text[],
	"bcd_size" text,
	"wetsuit_size" text,
	"boot_size" text,
	"fin_size" text,
	"weight_preference" text,
	"emergency_name" text,
	"emergency_phone" text,
	"nudged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "group_list_divers_email_lower" CHECK ("email" = lower("email"))
);
--> statement-breakpoint
CREATE TABLE "group_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL,
	"leader_name" text NOT NULL,
	"leader_email" text NOT NULL,
	"locale" text NOT NULL,
	"trip_date" date NOT NULL,
	"time_zone" text NOT NULL,
	"place" text NOT NULL,
	"boat_name" text,
	"boat_email" text,
	"sent_to_boat_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "capabilities" ADD COLUMN "group_list_id" uuid;--> statement-breakpoint
ALTER TABLE "capabilities" ADD COLUMN "group_list_diver_id" uuid;--> statement-breakpoint
CREATE INDEX "capabilities_group_list_idx" ON "capabilities" ("group_list_id");--> statement-breakpoint
CREATE INDEX "capabilities_group_list_diver_idx" ON "capabilities" ("group_list_diver_id");--> statement-breakpoint
CREATE UNIQUE INDEX "group_list_divers_one_per_email_idx" ON "group_list_divers" ("group_list_id","email") WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "group_lists_live_idx" ON "group_lists" ("trip_date") WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "group_lists_leader_email_idx" ON "group_lists" ("leader_email");--> statement-breakpoint
ALTER TABLE "capabilities" ADD CONSTRAINT "capabilities_group_list_id_group_lists_id_fkey" FOREIGN KEY ("group_list_id") REFERENCES "group_lists"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "capabilities" ADD CONSTRAINT "capabilities_group_list_diver_id_group_list_divers_id_fkey" FOREIGN KEY ("group_list_diver_id") REFERENCES "group_list_divers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "group_list_divers" ADD CONSTRAINT "group_list_divers_group_list_id_group_lists_id_fkey" FOREIGN KEY ("group_list_id") REFERENCES "group_lists"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "capabilities" DROP CONSTRAINT "capabilities_subject_by_purpose", ADD CONSTRAINT "capabilities_subject_by_purpose" CHECK (("purpose"::text in ('interest_unsubscribe') and "interest_id" is not null and "person_id" is null and "sent_to" is null and "user_account_id" is null and "setup_request_id" is null and "waiver_record_id" is null and "group_list_id" is null and "group_list_diver_id" is null) or ("purpose"::text in ('courtesy_email_unsubscribe', 'weekly_digest_unsubscribe', 'calendar_assignments', 'calendar_shop_trips', 'diver_sign_in', 'diver_session', 'dock_board') and "interest_id" is null and "person_id" is not null and "sent_to" is null and "user_account_id" is null and "setup_request_id" is null and "waiver_record_id" is null and "group_list_id" is null and "group_list_diver_id" is null) or ("purpose"::text in ('shore_alert_stop', 'bookkeeper_stop', 'shore_alert_confirm') and "interest_id" is null and "person_id" is null and "sent_to" is not null and "sent_to" = lower("sent_to") and "user_account_id" is null and "setup_request_id" is null and "waiver_record_id" is null and "group_list_id" is null and "group_list_diver_id" is null) or ("purpose"::text in ('email_verification', 'password_reset', 'magic_sign_in', 'demo_sign_in', 'invite') and "interest_id" is null and "person_id" is null and "sent_to" is null and "user_account_id" is not null and "setup_request_id" is null and "waiver_record_id" is null and "group_list_id" is null and "group_list_diver_id" is null) or ("purpose"::text in ('shop_setup') and "interest_id" is null and "person_id" is null and "sent_to" is null and "user_account_id" is null and "setup_request_id" is not null and "waiver_record_id" is null and "group_list_id" is null and "group_list_diver_id" is null) or ("purpose"::text in ('waiver_link', 'release_link') and "interest_id" is null and "person_id" is null and "sent_to" is null and "user_account_id" is null and "setup_request_id" is null and "waiver_record_id" is not null and "group_list_id" is null and "group_list_diver_id" is null) or ("purpose"::text in ('group_leader', 'group_join', 'group_boat') and "interest_id" is null and "person_id" is null and "sent_to" is null and "user_account_id" is null and "setup_request_id" is null and "waiver_record_id" is null and "group_list_id" is not null and "group_list_diver_id" is null) or ("purpose"::text in ('group_diver') and "interest_id" is null and "person_id" is null and "sent_to" is null and "user_account_id" is null and "setup_request_id" is null and "waiver_record_id" is null and "group_list_id" is null and "group_list_diver_id" is not null));--> statement-breakpoint
ALTER TABLE "capabilities" DROP CONSTRAINT "capabilities_scope_by_purpose", ADD CONSTRAINT "capabilities_scope_by_purpose" CHECK (("shop_id" is null) = ("purpose"::text in ('email_verification', 'password_reset', 'magic_sign_in', 'demo_sign_in', 'invite', 'shop_setup', 'group_leader', 'group_join', 'group_diver', 'group_boat')));--> statement-breakpoint
ALTER TABLE "capabilities" DROP CONSTRAINT "capabilities_expiry_by_purpose", ADD CONSTRAINT "capabilities_expiry_by_purpose" CHECK (("expires_at" is not null) = ("purpose"::text in ('shore_alert_confirm', 'email_verification', 'password_reset', 'magic_sign_in', 'demo_sign_in', 'invite', 'shop_setup', 'waiver_link', 'release_link', 'diver_sign_in', 'diver_session', 'group_leader', 'group_join', 'group_diver', 'group_boat')));--> statement-breakpoint
ALTER TABLE "capabilities" DROP CONSTRAINT "capabilities_accessed_only_when_reusable", ADD CONSTRAINT "capabilities_accessed_only_when_reusable" CHECK ("last_accessed_at" is null or "purpose"::text in ('calendar_assignments', 'calendar_shop_trips', 'diver_session', 'dock_board', 'group_leader', 'group_join', 'group_diver', 'group_boat'));