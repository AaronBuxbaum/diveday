DROP INDEX "people_shop_email_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "people_shop_email_unique" ON "people" ("shop_id","email") WHERE "deleted_at" is null and "email" is not null;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_email_canonical" CHECK ("email" = lower(btrim("email")));--> statement-breakpoint
ALTER TABLE "user_accounts" ADD CONSTRAINT "user_accounts_email_canonical" CHECK ("email" = lower(btrim("email")));