-- diveday:allow-destructive add-column-not-null pricing_volume_statements.covers_from: pre-pilot, no users, H-20260815-no-legacy; only the daily close inserts here
ALTER TABLE "pricing_volume_statements" ADD COLUMN "covers_from" timestamp with time zone NOT NULL;--> statement-breakpoint
-- diveday:allow-destructive add-column-not-null pricing_volume_statements.covers_to: pre-pilot, no users, H-20260815-no-legacy; only the daily close inserts here
ALTER TABLE "pricing_volume_statements" ADD COLUMN "covers_to" timestamp with time zone NOT NULL;