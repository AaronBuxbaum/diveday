CREATE SEQUENCE "public"."message_thread_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
ALTER TABLE "internal_notes" ADD COLUMN "seq" bigserial;--> statement-breakpoint
ALTER TABLE "buddy_team_events" ADD COLUMN "seq" bigserial;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD COLUMN "thread_seq" bigint DEFAULT nextval('message_thread_seq') NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_replies" ADD COLUMN "thread_seq" bigint DEFAULT nextval('message_thread_seq') NOT NULL;