CREATE TABLE "incident_alert_recipients" (
	"shop_id" uuid NOT NULL,
	"report_id" uuid,
	"person_id" uuid,
	"alarm_attempting_at" timestamp with time zone,
	"alarm_reached_at" timestamp with time zone,
	"alarm_text_claimed_at" timestamp with time zone,
	"all_clear_sent_at" timestamp with time zone,
	"all_clear_text_claimed_at" timestamp with time zone,
	CONSTRAINT "incident_alert_recipients_pkey" PRIMARY KEY("report_id","person_id"),
	CONSTRAINT "incident_alert_recipients_cleared_by_text_after_alarm" CHECK ("all_clear_text_claimed_at" is null or "alarm_text_claimed_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "missing_alert_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "missing_alert_lease_token" uuid;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "missing_all_clear_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "missing_all_clear_lease_token" uuid;--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_alerted_at: replaced by the lease's until and token columns; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_alerted_at";--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_alert_reached_person_ids: incident_alert_recipients holds one row per owner instead; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_alert_reached_person_ids";--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_alert_attempting_person_ids: incident_alert_recipients holds one row per owner instead; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_alert_attempting_person_ids";--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_all_clear_sent_person_ids: incident_alert_recipients holds one row per owner instead; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_all_clear_sent_person_ids";--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_all_clear_leased_at: replaced by the lease's until and token columns; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_all_clear_leased_at";--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_alert_texted_person_ids: incident_alert_recipients holds one row per owner instead; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_alert_texted_person_ids";--> statement-breakpoint
-- diveday:allow-destructive drop-column incident_reports.missing_all_clear_texted_person_ids: incident_alert_recipients holds one row per owner instead; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "incident_reports" DROP COLUMN "missing_all_clear_texted_person_ids";--> statement-breakpoint
CREATE INDEX "incident_alert_recipients_person_idx" ON "incident_alert_recipients" ("person_id");--> statement-breakpoint
ALTER TABLE "incident_alert_recipients" ADD CONSTRAINT "incident_alert_recipients_shop_id_shops_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id");--> statement-breakpoint
ALTER TABLE "incident_alert_recipients" ADD CONSTRAINT "incident_alert_recipients_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id");--> statement-breakpoint
ALTER TABLE "incident_alert_recipients" ADD CONSTRAINT "incident_alert_recipients_report_id_fk" FOREIGN KEY ("shop_id","report_id") REFERENCES "incident_reports"("shop_id","id") ON DELETE CASCADE;