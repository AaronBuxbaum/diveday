DROP INDEX "waiver_records_booking_current_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "waiver_records_booking_live_unique" ON "waiver_records" ("booking_id") WHERE "booking_id" is not null and "superseded_at" is null;--> statement-breakpoint
ALTER TABLE "waiver_records" ADD CONSTRAINT "waiver_records_status_matches_referral" CHECK (("status" <> 'completed' or not "medical_review_required")
        and ("status" <> 'medical_review' or "medical_review_required"));--> statement-breakpoint
ALTER TABLE "waiver_records" ADD CONSTRAINT "waiver_records_diver_signature_whole" CHECK (("status" in ('completed', 'medical_review')) = ("signed_at" is not null)
        and ("signed_at" is null) = ("consented_at" is null)
        and ("signed_at" is null) = ("signature_method" is null)
        and ("signed_at" is null) = ("completed_at" is null));--> statement-breakpoint
ALTER TABLE "waiver_records" ADD CONSTRAINT "waiver_records_integrity_pair" CHECK (("integrity_hash" is null) = ("integrity_version" is null));