CREATE TABLE "page_speeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"page" text NOT NULL,
	"device" text NOT NULL,
	"lcp_ms" integer,
	"inp_ms" integer,
	"cls" double precision,
	"ttfb_ms" integer
);
--> statement-breakpoint
CREATE TABLE "site_visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"visited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"area" text NOT NULL,
	"page" text NOT NULL,
	"shop_slug" text,
	"visitor" text NOT NULL,
	"source" text,
	"campaign" text,
	"device" text NOT NULL,
	"time_zone" text
);
--> statement-breakpoint
CREATE INDEX "page_speeds_measured_idx" ON "page_speeds" ("measured_at");--> statement-breakpoint
CREATE INDEX "site_visits_visited_idx" ON "site_visits" ("visited_at");