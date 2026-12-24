DROP INDEX "trip_reviews_shop_published_idx";--> statement-breakpoint
CREATE INDEX "trip_reviews_shop_published_idx" ON "trip_reviews" ("shop_id","published_at") WHERE "published_at" is not null;--> statement-breakpoint
ALTER TABLE "user_accounts" ADD CONSTRAINT "user_accounts_email_verified_with_instant" CHECK ("email_verified" = ("email_verified_at" is not null));