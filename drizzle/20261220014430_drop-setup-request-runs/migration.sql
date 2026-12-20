-- diveday:allow-destructive drop-column setup_requests.runs_boat: the sign-up form no longer asks it and nothing reads it; Aaron decided 2026-12-19 not to ask the question (#5408); pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "setup_requests" DROP COLUMN "runs_boat";--> statement-breakpoint
-- diveday:allow-destructive drop-column setup_requests.runs_shore: the sign-up form no longer asks it and nothing reads it; Aaron decided 2026-12-19 not to ask the question (#5408); pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "setup_requests" DROP COLUMN "runs_shore";--> statement-breakpoint
-- diveday:allow-destructive drop-column setup_requests.runs_pool: the sign-up form no longer asks it and nothing reads it; Aaron decided 2026-12-19 not to ask the question (#5408); pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "setup_requests" DROP COLUMN "runs_pool";