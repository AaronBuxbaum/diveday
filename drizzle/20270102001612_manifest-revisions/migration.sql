CREATE TABLE "manifest_revisions" (
	"shop_id" uuid,
	"trip_id" uuid,
	"revision" integer NOT NULL,
	CONSTRAINT "manifest_revisions_pk" PRIMARY KEY("shop_id","trip_id"),
	CONSTRAINT "manifest_revisions_positive" CHECK ("revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "manifest_revisions" ADD CONSTRAINT "manifest_revisions_shop_id_shops_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "manifest_revisions" ADD CONSTRAINT "manifest_revisions_trip_id_trips_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "manifest_revisions" ADD CONSTRAINT "manifest_revisions_trip_shop_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;