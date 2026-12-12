CREATE UNIQUE INDEX "account_sessions_shop_id_id_unique" ON "account_sessions" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "claude_usage_shop_id_id_unique" ON "claude_usage" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "cards_shop_id_id_unique" ON "cards" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_dives_shop_id_id_unique" ON "computer_dives" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_import_batches_shop_id_id_unique" ON "computer_import_batches" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "course_form_versions_shop_id_id_unique" ON "course_form_versions" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "course_forms_shop_id_id_unique" ON "course_forms" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "courses_shop_id_id_unique" ON "courses" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_credentials_shop_id_id_unique" ON "staff_credentials" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "pre_departure_checklist_items_shop_id_id_unique" ON "pre_departure_checklist_items" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "roll_call_events_shop_id_id_unique" ON "roll_call_events" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "dive_sites_shop_id_id_unique" ON "dive_sites" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "gear_items_shop_id_id_unique" ON "gear_items" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_report_people_shop_id_id_unique" ON "incident_report_people" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_reports_shop_id_id_unique" ON "incident_reports" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_events_shop_id_id_unique" ON "integration_events" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "shop_integrations_shop_id_id_unique" ON "shop_integrations" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_messages_shop_id_id_unique" ON "inbound_messages" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_shop_id_id_unique" ON "notification_deliveries" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "booking_checkouts_shop_id_id_unique" ON "booking_checkouts" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "deals_shop_id_id_unique" ON "deals" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "dive_packages_shop_id_id_unique" ON "dive_packages" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_shop_id_id_unique" ON "orders" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_reviews_shop_id_id_unique" ON "trip_reviews" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "safety_drills_shop_id_id_unique" ON "safety_drills" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "boats_shop_id_id_unique" ON "boats" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_lenses_shop_id_id_unique" ON "trip_lenses" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_series_shop_id_id_unique" ON "trip_series" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "waiver_records_shop_id_id_unique" ON "waiver_records" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "waiver_templates_shop_id_id_unique" ON "waiver_templates" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_gear_items_shop_id_id_unique" ON "customer_gear_items" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_events_shop_id_id_unique" ON "work_order_events" ("shop_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_orders_shop_id_id_unique" ON "work_orders" ("shop_id","id");--> statement-breakpoint
ALTER TABLE "activity_events" ADD CONSTRAINT "activity_events_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_stage_events" ADD CONSTRAINT "trip_stage_events_dive_site_id_fk" FOREIGN KEY ("shop_id","dive_site_id") REFERENCES "dive_sites"("shop_id","id");--> statement-breakpoint
ALTER TABLE "claude_call_content" ADD CONSTRAINT "claude_call_content_usage_id_fk" FOREIGN KEY ("shop_id","usage_id") REFERENCES "claude_usage"("shop_id","id");--> statement-breakpoint
ALTER TABLE "departure_boat_safety_snapshots" ADD CONSTRAINT "departure_boat_safety_snapshots_boat_id_fk" FOREIGN KEY ("shop_id","boat_id") REFERENCES "boats"("shop_id","id");--> statement-breakpoint
ALTER TABLE "capabilities" ADD CONSTRAINT "capabilities_waiver_record_id_fk" FOREIGN KEY ("shop_id","waiver_record_id") REFERENCES "waiver_records"("shop_id","id");--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_listed_from_certification_id_fk" FOREIGN KEY ("shop_id","listed_from_certification_id") REFERENCES "cards"("shop_id","id");--> statement-breakpoint
ALTER TABLE "certification_junior_reviews" ADD CONSTRAINT "certification_junior_reviews_certification_id_fk" FOREIGN KEY ("shop_id","certification_id") REFERENCES "cards"("shop_id","id");--> statement-breakpoint
ALTER TABLE "computer_dive_profiles" ADD CONSTRAINT "computer_dive_profiles_dive_id_fk" FOREIGN KEY ("shop_id","dive_id") REFERENCES "computer_dives"("shop_id","id");--> statement-breakpoint
ALTER TABLE "computer_dives" ADD CONSTRAINT "computer_dives_batch_id_fk" FOREIGN KEY ("shop_id","batch_id") REFERENCES "computer_import_batches"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_form_records" ADD CONSTRAINT "course_form_records_form_id_fk" FOREIGN KEY ("shop_id","form_id") REFERENCES "course_forms"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_form_records" ADD CONSTRAINT "course_form_records_form_version_id_fk" FOREIGN KEY ("shop_id","form_version_id") REFERENCES "course_form_versions"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_form_requirements" ADD CONSTRAINT "course_form_requirements_course_id_fk" FOREIGN KEY ("shop_id","course_id") REFERENCES "courses"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_form_requirements" ADD CONSTRAINT "course_form_requirements_form_id_fk" FOREIGN KEY ("shop_id","form_id") REFERENCES "course_forms"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_form_versions" ADD CONSTRAINT "course_form_versions_form_id_fk" FOREIGN KEY ("shop_id","form_id") REFERENCES "course_forms"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_elearning_codes" ADD CONSTRAINT "course_elearning_codes_course_id_fk" FOREIGN KEY ("shop_id","course_id") REFERENCES "courses"("shop_id","id");--> statement-breakpoint
ALTER TABLE "course_session_progress" ADD CONSTRAINT "course_session_progress_course_id_fk" FOREIGN KEY ("shop_id","course_id") REFERENCES "courses"("shop_id","id");--> statement-breakpoint
ALTER TABLE "staff_credential_history" ADD CONSTRAINT "staff_credential_history_credential_id_fk" FOREIGN KEY ("shop_id","credential_id") REFERENCES "staff_credentials"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_series_crew" ADD CONSTRAINT "trip_series_crew_series_id_fk" FOREIGN KEY ("shop_id","series_id") REFERENCES "trip_series"("shop_id","id");--> statement-breakpoint
ALTER TABLE "boat_snags" ADD CONSTRAINT "boat_snags_boat_id_fk" FOREIGN KEY ("shop_id","boat_id") REFERENCES "boats"("shop_id","id");--> statement-breakpoint
ALTER TABLE "boat_snags" ADD CONSTRAINT "boat_snags_checklist_item_id_fk" FOREIGN KEY ("shop_id","checklist_item_id") REFERENCES "pre_departure_checklist_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "pre_departure_check_events" ADD CONSTRAINT "pre_departure_check_events_checklist_item_id_fk" FOREIGN KEY ("shop_id","checklist_item_id") REFERENCES "pre_departure_checklist_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "roll_call_events" ADD CONSTRAINT "roll_call_events_retracts_event_id_fk" FOREIGN KEY ("shop_id","retracts_event_id") REFERENCES "roll_call_events"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_blowout_divers" ADD CONSTRAINT "trip_blowout_divers_blowout_id_fk" FOREIGN KEY ("shop_id","blowout_id") REFERENCES "trip_blowouts"("shop_id","id");--> statement-breakpoint
ALTER TABLE "dive_site_creatures" ADD CONSTRAINT "dive_site_creatures_dive_site_id_fk" FOREIGN KEY ("shop_id","dive_site_id") REFERENCES "dive_sites"("shop_id","id");--> statement-breakpoint
ALTER TABLE "marine_life_requests" ADD CONSTRAINT "marine_life_requests_dive_site_id_fk" FOREIGN KEY ("shop_id","dive_site_id") REFERENCES "dive_sites"("shop_id","id");--> statement-breakpoint
ALTER TABLE "gear_items" ADD CONSTRAINT "gear_items_aboard_boat_id_fk" FOREIGN KEY ("shop_id","aboard_boat_id") REFERENCES "boats"("shop_id","id");--> statement-breakpoint
ALTER TABLE "gear_reservations" ADD CONSTRAINT "gear_reservations_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "gear_reservations" ADD CONSTRAINT "gear_reservations_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "gear_service_events" ADD CONSTRAINT "gear_service_events_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "prior_gear_assignments" ADD CONSTRAINT "prior_gear_assignments_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "incident_report_addenda" ADD CONSTRAINT "incident_report_addenda_report_id_fk" FOREIGN KEY ("shop_id","report_id") REFERENCES "incident_reports"("shop_id","id");--> statement-breakpoint
ALTER TABLE "incident_report_people" ADD CONSTRAINT "incident_report_people_report_id_fk" FOREIGN KEY ("shop_id","report_id") REFERENCES "incident_reports"("shop_id","id");--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_dive_site_id_fk" FOREIGN KEY ("shop_id","dive_site_id") REFERENCES "dive_sites"("shop_id","id");--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_missing_subject_row_id_fk" FOREIGN KEY ("shop_id","missing_subject_row_id") REFERENCES "incident_report_people"("shop_id","id");--> statement-breakpoint
ALTER TABLE "integration_deliveries" ADD CONSTRAINT "integration_deliveries_event_id_fk" FOREIGN KEY ("shop_id","event_id") REFERENCES "integration_events"("shop_id","id");--> statement-breakpoint
ALTER TABLE "integration_deliveries" ADD CONSTRAINT "integration_deliveries_integration_id_fk" FOREIGN KEY ("shop_id","integration_id") REFERENCES "shop_integrations"("shop_id","id");--> statement-breakpoint
ALTER TABLE "interests" ADD CONSTRAINT "interests_course_id_fk" FOREIGN KEY ("shop_id","course_id") REFERENCES "courses"("shop_id","id");--> statement-breakpoint
ALTER TABLE "interests" ADD CONSTRAINT "interests_parent_interest_id_fk" FOREIGN KEY ("shop_id","parent_interest_id") REFERENCES "interests"("shop_id","id");--> statement-breakpoint
ALTER TABLE "interests" ADD CONSTRAINT "interests_promo_id_fk" FOREIGN KEY ("shop_id","promo_id") REFERENCES "deals"("shop_id","id");--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_in_reply_to_delivery_id_fk" FOREIGN KEY ("shop_id","in_reply_to_delivery_id") REFERENCES "notification_deliveries"("shop_id","id");--> statement-breakpoint
ALTER TABLE "staff_replies" ADD CONSTRAINT "staff_replies_inbound_message_id_fk" FOREIGN KEY ("shop_id","inbound_message_id") REFERENCES "inbound_messages"("shop_id","id");--> statement-breakpoint
ALTER TABLE "account_passkey_challenges" ADD CONSTRAINT "account_passkey_challenges_account_session_id_fk" FOREIGN KEY ("shop_id","account_session_id") REFERENCES "account_sessions"("shop_id","id");--> statement-breakpoint
ALTER TABLE "booking_checkout_bookings" ADD CONSTRAINT "booking_checkout_bookings_checkout_id_fk" FOREIGN KEY ("shop_id","checkout_id") REFERENCES "booking_checkouts"("shop_id","id");--> statement-breakpoint
ALTER TABLE "booking_checkouts" ADD CONSTRAINT "booking_checkouts_deal_id_fk" FOREIGN KEY ("shop_id","deal_id") REFERENCES "deals"("shop_id","id");--> statement-breakpoint
ALTER TABLE "dive_package_entitlements" ADD CONSTRAINT "dive_package_entitlements_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "dive_package_entitlements" ADD CONSTRAINT "dive_package_entitlements_package_id_fk" FOREIGN KEY ("shop_id","package_id") REFERENCES "dive_packages"("shop_id","id");--> statement-breakpoint
ALTER TABLE "order_line_items" ADD CONSTRAINT "order_line_items_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "order_line_items" ADD CONSTRAINT "order_line_items_package_id_fk" FOREIGN KEY ("shop_id","package_id") REFERENCES "dive_packages"("shop_id","id");--> statement-breakpoint
ALTER TABLE "package_gifts" ADD CONSTRAINT "package_gifts_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_checkout_id_fk" FOREIGN KEY ("shop_id","checkout_id") REFERENCES "booking_checkouts"("shop_id","id");--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "payment_operation_intents" ADD CONSTRAINT "payment_operation_intents_checkout_id_fk" FOREIGN KEY ("shop_id","checkout_id") REFERENCES "booking_checkouts"("shop_id","id");--> statement-breakpoint
ALTER TABLE "payment_operation_intents" ADD CONSTRAINT "payment_operation_intents_deal_id_fk" FOREIGN KEY ("shop_id","deal_id") REFERENCES "deals"("shop_id","id");--> statement-breakpoint
ALTER TABLE "payment_operation_intents" ADD CONSTRAINT "payment_operation_intents_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "stripe_refund_failures" ADD CONSTRAINT "stripe_refund_failures_checkout_id_fk" FOREIGN KEY ("shop_id","checkout_id") REFERENCES "booking_checkouts"("shop_id","id");--> statement-breakpoint
ALTER TABLE "stripe_refund_failures" ADD CONSTRAINT "stripe_refund_failures_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "review_moderation_events" ADD CONSTRAINT "review_moderation_events_review_id_fk" FOREIGN KEY ("shop_id","review_id") REFERENCES "trip_reviews"("shop_id","id");--> statement-breakpoint
ALTER TABLE "review_replies" ADD CONSTRAINT "review_replies_review_id_fk" FOREIGN KEY ("shop_id","review_id") REFERENCES "trip_reviews"("shop_id","id");--> statement-breakpoint
ALTER TABLE "safety_drill_participants" ADD CONSTRAINT "safety_drill_participants_drill_id_fk" FOREIGN KEY ("shop_id","drill_id") REFERENCES "safety_drills"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_sightings" ADD CONSTRAINT "trip_sightings_dive_site_id_fk" FOREIGN KEY ("shop_id","dive_site_id") REFERENCES "dive_sites"("shop_id","id");--> statement-breakpoint
ALTER TABLE "executed_dives" ADD CONSTRAINT "executed_dives_actual_site_id_fk" FOREIGN KEY ("shop_id","actual_site_id") REFERENCES "dive_sites"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trip_series_skips" ADD CONSTRAINT "trip_series_skips_series_id_fk" FOREIGN KEY ("shop_id","series_id") REFERENCES "trip_series"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_boat_id_fk" FOREIGN KEY ("shop_id","boat_id") REFERENCES "boats"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_course_id_fk" FOREIGN KEY ("shop_id","course_id") REFERENCES "courses"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_lens_id_fk" FOREIGN KEY ("shop_id","lens_id") REFERENCES "trip_lenses"("shop_id","id");--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_series_id_fk" FOREIGN KEY ("shop_id","series_id") REFERENCES "trip_series"("shop_id","id");--> statement-breakpoint
ALTER TABLE "waiver_deliveries" ADD CONSTRAINT "waiver_deliveries_waiver_record_id_fk" FOREIGN KEY ("shop_id","waiver_record_id") REFERENCES "waiver_records"("shop_id","id");--> statement-breakpoint
ALTER TABLE "waiver_drafts" ADD CONSTRAINT "waiver_drafts_waiver_record_id_fk" FOREIGN KEY ("shop_id","waiver_record_id") REFERENCES "waiver_records"("shop_id","id");--> statement-breakpoint
ALTER TABLE "waiver_materiality_decisions" ADD CONSTRAINT "waiver_materiality_decisions_template_id_fk" FOREIGN KEY ("shop_id","template_id") REFERENCES "waiver_templates"("shop_id","id");--> statement-breakpoint
ALTER TABLE "waiver_records" ADD CONSTRAINT "waiver_records_template_id_fk" FOREIGN KEY ("shop_id","template_id") REFERENCES "waiver_templates"("shop_id","id");--> statement-breakpoint
ALTER TABLE "waiver_seal_acknowledgements" ADD CONSTRAINT "waiver_seal_acknowledgements_waiver_record_id_fk" FOREIGN KEY ("shop_id","waiver_record_id") REFERENCES "waiver_records"("shop_id","id");--> statement-breakpoint
ALTER TABLE "customer_gear_notices" ADD CONSTRAINT "customer_gear_notices_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "customer_gear_notices" ADD CONSTRAINT "customer_gear_notices_work_order_event_id_fk" FOREIGN KEY ("shop_id","work_order_event_id") REFERENCES "work_order_events"("shop_id","id");--> statement-breakpoint
ALTER TABLE "customer_gear_notices" ADD CONSTRAINT "customer_gear_notices_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "customer_gear_reminder_settings" ADD CONSTRAINT "customer_gear_reminder_settings_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_bills" ADD CONSTRAINT "work_order_bills_order_id_fk" FOREIGN KEY ("shop_id","order_id") REFERENCES "orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_bills" ADD CONSTRAINT "work_order_bills_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_care" ADD CONSTRAINT "work_order_care_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_care" ADD CONSTRAINT "work_order_care_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_events" ADD CONSTRAINT "work_order_events_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_items" ADD CONSTRAINT "work_order_items_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_items" ADD CONSTRAINT "work_order_items_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_order_lines" ADD CONSTRAINT "work_order_lines_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id");--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id");