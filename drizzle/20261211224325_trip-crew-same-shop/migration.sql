ALTER TABLE "trip_assignments" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_shop_id_shops_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_assigned_by_person_id_fk" FOREIGN KEY ("shop_id","assigned_by_person_id") REFERENCES "people"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_training_plan_instructor_person_id_fk" FOREIGN KEY ("shop_id","training_plan_instructor_person_id") REFERENCES "people"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_training_plan_by_person_id_fk" FOREIGN KEY ("shop_id","training_plan_by_person_id") REFERENCES "people"("shop_id","id");--> statement-breakpoint
UPDATE "trip_assignments" SET "shop_id" = "trips"."shop_id" FROM "trips" WHERE "trips"."id" = "trip_assignments"."trip_id" AND "trip_assignments"."shop_id" IS NULL;--> statement-breakpoint
ALTER TABLE "trip_assignments" ADD CONSTRAINT "trip_assignments_shop_present" CHECK ("shop_id" is not null);