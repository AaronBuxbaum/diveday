CREATE UNIQUE INDEX "shops_id_currency_unique" ON "shops" ("id","currency");--> statement-breakpoint
ALTER TABLE "collection_entries" ADD CONSTRAINT "collection_entries_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "booking_payment_events" ADD CONSTRAINT "booking_payment_events_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "booking_checkouts" ADD CONSTRAINT "booking_checkouts_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "trip_credit_entries" ADD CONSTRAINT "trip_credit_entries_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");