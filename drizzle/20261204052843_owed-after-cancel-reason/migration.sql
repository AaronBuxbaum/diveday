CREATE TYPE "cancelled_by" AS ENUM('diver', 'shop');--> statement-breakpoint
CREATE TYPE "owed_after_cancel_reason" AS ENUM('counter_payment', 'card_not_sent', 'refund_failed', 'no_policy', 'turned_away', 'crew_removed');--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "cancellation_refund_owed_reason" "owed_after_cancel_reason";--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "cancellation_refund_owed_by" "cancelled_by";--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_owed_after_cancel_is_whole" CHECK (("cancellation_refund_owed_at" is null) = ("cancellation_refund_owed_reason" is null) and ("cancellation_refund_owed_at" is null) = ("cancellation_refund_owed_by" is null));