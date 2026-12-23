CREATE TABLE "platform_signals" (
	"id" text PRIMARY KEY,
	"ok" boolean NOT NULL,
	"as_of" timestamp with time zone,
	"count" integer,
	"reason" text,
	"checked_at" timestamp with time zone NOT NULL
);
