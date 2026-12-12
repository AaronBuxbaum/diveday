CREATE TYPE "currency_code" AS ENUM('usd', 'eur', 'gbp', 'cad', 'aud', 'nzd', 'mxn', 'brl', 'thb', 'idr', 'php', 'myr', 'sgd', 'jpy', 'egp', 'zar', 'ils', 'chf', 'dkk', 'nok', 'sek');--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_party_lead_booking_id_fk" FOREIGN KEY ("shop_id","party_lead_booking_id") REFERENCES "bookings"("shop_id","id");--> statement-breakpoint
ALTER TABLE "collection_entries" ADD CONSTRAINT "collection_entries_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "pricing_volume_statements" ADD CONSTRAINT "pricing_volume_statements_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_party_lead_not_self" CHECK ("party_lead_booking_id" <> "id");--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "interests" ADD CONSTRAINT "interests_charter_quote_currency_known" CHECK ("charter_quote_currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "booking_payment_events" ADD CONSTRAINT "booking_payment_events_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "booking_checkouts" ADD CONSTRAINT "booking_checkouts_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));--> statement-breakpoint
ALTER TABLE "trip_credit_entries" ADD CONSTRAINT "trip_credit_entries_currency_known" CHECK ("currency" = any(enum_range(null::currency_code)::text[]));