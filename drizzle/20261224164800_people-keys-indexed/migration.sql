CREATE INDEX "people_merged_into_idx" ON "people" ("merged_into_person_id") WHERE "merged_into_person_id" is not null;--> statement-breakpoint
CREATE INDEX "private_person_photo_uploads_person_idx" ON "private_person_photo_uploads" ("shop_id","person_id");--> statement-breakpoint
CREATE INDEX "integration_oauth_states_person_idx" ON "integration_oauth_states" ("shop_id","person_id");