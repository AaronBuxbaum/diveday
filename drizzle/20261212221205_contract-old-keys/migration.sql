-- diveday:allow-destructive drop-constraint account_sessions.account_sessions_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "account_sessions" DROP CONSTRAINT "account_sessions_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint activity_events.activity_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "activity_events" DROP CONSTRAINT "activity_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint activity_events.activity_events_actor_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "activity_events" DROP CONSTRAINT "activity_events_actor_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint activity_events.activity_events_subject_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "activity_events" DROP CONSTRAINT "activity_events_subject_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_not_made_events.dive_not_made_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_not_made_events" DROP CONSTRAINT "dive_not_made_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_not_made_events.dive_not_made_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_not_made_events" DROP CONSTRAINT "dive_not_made_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint form_drafts.form_drafts_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "form_drafts" DROP CONSTRAINT "form_drafts_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint internal_notes.internal_notes_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "internal_notes" DROP CONSTRAINT "internal_notes_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint internal_notes.internal_notes_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "internal_notes" DROP CONSTRAINT "internal_notes_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint internal_notes.internal_notes_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "internal_notes" DROP CONSTRAINT "internal_notes_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint internal_notes.internal_notes_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "internal_notes" DROP CONSTRAINT "internal_notes_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint today_read_marks.today_read_marks_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "today_read_marks" DROP CONSTRAINT "today_read_marks_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_change_events.trip_change_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_change_events" DROP CONSTRAINT "trip_change_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_read_marks.trip_read_marks_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_read_marks" DROP CONSTRAINT "trip_read_marks_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_read_marks.trip_read_marks_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_read_marks" DROP CONSTRAINT "trip_read_marks_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_stage_events.trip_stage_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_stage_events" DROP CONSTRAINT "trip_stage_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_stage_events.trip_stage_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_stage_events" DROP CONSTRAINT "trip_stage_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint claude_call_content.claude_call_content_usage_id_claude_usage_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "claude_call_content" DROP CONSTRAINT "claude_call_content_usage_id_claude_usage_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_capabilities.booking_capabilities_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_capabilities" DROP CONSTRAINT "booking_capabilities_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_referrals.booking_referrals_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_referrals" DROP CONSTRAINT "booking_referrals_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_referrals.booking_referrals_referred_by_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_referrals" DROP CONSTRAINT "booking_referrals_referred_by_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_course_next_step_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_course_next_step_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_course_followup_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_course_followup_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_course_materials_done_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_course_materials_done_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_referred_in_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_referred_in_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_referral_form_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_referral_form_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_referral_record_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_referral_record_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_training_marked_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_training_marked_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_training_plan_instructor_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_training_plan_instructor_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_training_plan_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_training_plan_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint bookings.bookings_training_cleared_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_training_cleared_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_help_requests.trip_help_requests_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_help_requests" DROP CONSTRAINT "trip_help_requests_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_help_requests.trip_help_requests_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_help_requests" DROP CONSTRAINT "trip_help_requests_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_reviewed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_reviewed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_issued_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_issued_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_processed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_processed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_junior_status_verified_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_junior_status_verified_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint cards.cards_agency_check_verdict_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "cards" DROP CONSTRAINT "cards_agency_check_verdict_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint certification_junior_reviews.certification_junior_reviews_certification_id_cards_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "certification_junior_reviews" DROP CONSTRAINT "certification_junior_reviews_certification_id_cards_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint certification_junior_reviews.certification_junior_reviews_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "certification_junior_reviews" DROP CONSTRAINT "certification_junior_reviews_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint certification_junior_reviews.certification_junior_reviews_XBkZaqg9nyJ5_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "certification_junior_reviews" DROP CONSTRAINT "certification_junior_reviews_XBkZaqg9nyJ5_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint prior_visits.prior_visits_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "prior_visits" DROP CONSTRAINT "prior_visits_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dive_profiles.computer_dive_profiles_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dive_profiles" DROP CONSTRAINT "computer_dive_profiles_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dive_profiles.computer_dive_profiles_dive_id_computer_dives_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dive_profiles" DROP CONSTRAINT "computer_dive_profiles_dive_id_computer_dives_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dives.computer_dives_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dives" DROP CONSTRAINT "computer_dives_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dives.computer_dives_batch_id_computer_import_batches_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dives" DROP CONSTRAINT "computer_dives_batch_id_computer_import_batches_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_import_batches.computer_import_batches_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_import_batches" DROP CONSTRAINT "computer_import_batches_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_conservation.trip_conservation_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_conservation" DROP CONSTRAINT "trip_conservation_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_conservation.trip_conservation_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_conservation" DROP CONSTRAINT "trip_conservation_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_form_id_course_forms_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_form_id_course_forms_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_Ynzi8aSsVWKW_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_Ynzi8aSsVWKW_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_signed_via_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_signed_via_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_records.course_form_records_anonymized_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_records" DROP CONSTRAINT "course_form_records_anonymized_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_requirements.course_form_requirements_course_id_courses_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_requirements" DROP CONSTRAINT "course_form_requirements_course_id_courses_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_requirements.course_form_requirements_form_id_course_forms_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_requirements" DROP CONSTRAINT "course_form_requirements_form_id_course_forms_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_versions.course_form_versions_form_id_course_forms_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_versions" DROP CONSTRAINT "course_form_versions_form_id_course_forms_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_form_versions.course_form_versions_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_form_versions" DROP CONSTRAINT "course_form_versions_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_elearning_codes.course_elearning_codes_course_id_courses_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_elearning_codes" DROP CONSTRAINT "course_elearning_codes_course_id_courses_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_elearning_codes.course_elearning_codes_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_elearning_codes" DROP CONSTRAINT "course_elearning_codes_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_elearning_codes.course_elearning_codes_assigned_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_elearning_codes" DROP CONSTRAINT "course_elearning_codes_assigned_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_session_progress.course_session_progress_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_session_progress" DROP CONSTRAINT "course_session_progress_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_session_progress.course_session_progress_course_id_courses_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_session_progress" DROP CONSTRAINT "course_session_progress_course_id_courses_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_session_progress.course_session_progress_done_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_session_progress" DROP CONSTRAINT "course_session_progress_done_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_assignment_requests.crew_assignment_requests_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_assignment_requests" DROP CONSTRAINT "crew_assignment_requests_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_assignment_requests.crew_assignment_requests_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_assignment_requests" DROP CONSTRAINT "crew_assignment_requests_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_assignment_requests.crew_assignment_requests_decided_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_assignment_requests" DROP CONSTRAINT "crew_assignment_requests_decided_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_availability_blocks.crew_availability_blocks_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_availability_blocks" DROP CONSTRAINT "crew_availability_blocks_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_availability_blocks.crew_availability_blocks_decided_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_availability_blocks" DROP CONSTRAINT "crew_availability_blocks_decided_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_availability_blocks.crew_availability_blocks_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_availability_blocks" DROP CONSTRAINT "crew_availability_blocks_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_away_acknowledgements.crew_away_acknowledgements_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_away_acknowledgements" DROP CONSTRAINT "crew_away_acknowledgements_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_away_acknowledgements.crew_away_acknowledgements_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_away_acknowledgements" DROP CONSTRAINT "crew_away_acknowledgements_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_notices.crew_notices_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_notices" DROP CONSTRAINT "crew_notices_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_notices.crew_notices_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_notices" DROP CONSTRAINT "crew_notices_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_credential_history.staff_credential_history_32OPkfKC4FnJ_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_credential_history" DROP CONSTRAINT "staff_credential_history_32OPkfKC4FnJ_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_credentials.staff_credentials_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_credentials" DROP CONSTRAINT "staff_credentials_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_credentials.staff_credentials_reviewed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_credentials" DROP CONSTRAINT "staff_credentials_reviewed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_credentials.staff_credentials_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_credentials" DROP CONSTRAINT "staff_credentials_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_shifts.staff_shifts_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_shifts" DROP CONSTRAINT "staff_shifts_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_shifts.staff_shifts_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_shifts" DROP CONSTRAINT "staff_shifts_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_assignments.trip_assignments_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_assignments" DROP CONSTRAINT "trip_assignments_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_assignments.trip_assignments_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_assignments" DROP CONSTRAINT "trip_assignments_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_assignments.trip_assignments_3aJnSAzIDZmj_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_assignments" DROP CONSTRAINT "trip_assignments_3aJnSAzIDZmj_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_assignments.trip_assignments_training_plan_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_assignments" DROP CONSTRAINT "trip_assignments_training_plan_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_series_crew.trip_series_crew_series_id_trip_series_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_series_crew" DROP CONSTRAINT "trip_series_crew_series_id_trip_series_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_series_crew.trip_series_crew_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_series_crew" DROP CONSTRAINT "trip_series_crew_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boarding_observations.boarding_observations_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boarding_observations" DROP CONSTRAINT "boarding_observations_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boarding_observations.boarding_observations_dismissed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boarding_observations" DROP CONSTRAINT "boarding_observations_dismissed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint departure_notes.departure_notes_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "departure_notes" DROP CONSTRAINT "departure_notes_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint lost_items.lost_items_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "lost_items" DROP CONSTRAINT "lost_items_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint lost_items.lost_items_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "lost_items" DROP CONSTRAINT "lost_items_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint lost_items.lost_items_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "lost_items" DROP CONSTRAINT "lost_items_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_boat_id_boats_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_boat_id_boats_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_scbYNnLxsRZb_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_scbYNnLxsRZb_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_noted_on_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_noted_on_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_noted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_noted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_still_there_on_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_still_there_on_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_still_there_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_still_there_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_fixed_on_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_fixed_on_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint boat_snags.boat_snags_fixed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "boat_snags" DROP CONSTRAINT "boat_snags_fixed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_arrival_events.booking_arrival_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_arrival_events" DROP CONSTRAINT "booking_arrival_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_arrival_events.booking_arrival_events_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_arrival_events" DROP CONSTRAINT "booking_arrival_events_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_arrival_events.booking_arrival_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_arrival_events" DROP CONSTRAINT "booking_arrival_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint buddy_team_events.buddy_team_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "buddy_team_events" DROP CONSTRAINT "buddy_team_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint buddy_team_events.buddy_team_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "buddy_team_events" DROP CONSTRAINT "buddy_team_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint buddy_team_members.buddy_team_members_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "buddy_team_members" DROP CONSTRAINT "buddy_team_members_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint buddy_team_members.buddy_team_members_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "buddy_team_members" DROP CONSTRAINT "buddy_team_members_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint buddy_team_members.buddy_team_members_crew_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "buddy_team_members" DROP CONSTRAINT "buddy_team_members_crew_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint buddy_team_members.buddy_team_members_paired_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "buddy_team_members" DROP CONSTRAINT "buddy_team_members_paired_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint departure_boat_safety_snapshots.departure_boat_safety_snapshots_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "departure_boat_safety_snapshots" DROP CONSTRAINT "departure_boat_safety_snapshots_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint departure_boat_safety_snapshots.departure_boat_safety_snapshots_boat_id_boats_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "departure_boat_safety_snapshots" DROP CONSTRAINT "departure_boat_safety_snapshots_boat_id_boats_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint disruption_recovery_events.disruption_recovery_events_actor_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "disruption_recovery_events" DROP CONSTRAINT "disruption_recovery_events_actor_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_participation_notes.dive_participation_notes_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_participation_notes" DROP CONSTRAINT "dive_participation_notes_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_participation_notes.dive_participation_notes_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_participation_notes" DROP CONSTRAINT "dive_participation_notes_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_participation_notes.dive_participation_notes_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_participation_notes" DROP CONSTRAINT "dive_participation_notes_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint pre_departure_check_events.pre_departure_check_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pre_departure_check_events" DROP CONSTRAINT "pre_departure_check_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint pre_departure_check_events.pre_departure_check_events_Sm6KHU4KNFB1_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pre_departure_check_events" DROP CONSTRAINT "pre_departure_check_events_Sm6KHU4KNFB1_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint pre_departure_check_events.pre_departure_check_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pre_departure_check_events" DROP CONSTRAINT "pre_departure_check_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint pre_departure_checklist_items.pre_departure_checklist_items_c6mRO9ZNpkkg_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pre_departure_checklist_items" DROP CONSTRAINT "pre_departure_checklist_items_c6mRO9ZNpkkg_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint roll_call_deck_counts.roll_call_deck_counts_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "roll_call_deck_counts" DROP CONSTRAINT "roll_call_deck_counts_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint roll_call_deck_counts.roll_call_deck_counts_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "roll_call_deck_counts" DROP CONSTRAINT "roll_call_deck_counts_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint roll_call_events.roll_call_events_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "roll_call_events" DROP CONSTRAINT "roll_call_events_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint roll_call_events.roll_call_events_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "roll_call_events" DROP CONSTRAINT "roll_call_events_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint roll_call_events.roll_call_events_crew_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "roll_call_events" DROP CONSTRAINT "roll_call_events_crew_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint roll_call_events.roll_call_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "roll_call_events" DROP CONSTRAINT "roll_call_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint safety_drill_participants.safety_drill_participants_drill_id_safety_drills_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "safety_drill_participants" DROP CONSTRAINT "safety_drill_participants_drill_id_safety_drills_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint safety_drill_participants.safety_drill_participants_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "safety_drill_participants" DROP CONSTRAINT "safety_drill_participants_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint safety_drills.safety_drills_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "safety_drills" DROP CONSTRAINT "safety_drills_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint safety_drills.safety_drills_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "safety_drills" DROP CONSTRAINT "safety_drills_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_blowout_divers.trip_blowout_divers_blowout_id_trip_blowouts_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_blowout_divers" DROP CONSTRAINT "trip_blowout_divers_blowout_id_trip_blowouts_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_blowout_divers.trip_blowout_divers_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_blowout_divers" DROP CONSTRAINT "trip_blowout_divers_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_blowout_divers.trip_blowout_divers_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_blowout_divers" DROP CONSTRAINT "trip_blowout_divers_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_blowouts.trip_blowouts_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_blowouts" DROP CONSTRAINT "trip_blowouts_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_blowouts.trip_blowouts_called_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_blowouts" DROP CONSTRAINT "trip_blowouts_called_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_site_creatures.dive_site_creatures_dive_site_id_dive_sites_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_site_creatures" DROP CONSTRAINT "dive_site_creatures_dive_site_id_dive_sites_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_sites.dive_sites_planning_note_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_sites" DROP CONSTRAINT "dive_sites_planning_note_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint marine_life_requests.marine_life_requests_requested_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "marine_life_requests" DROP CONSTRAINT "marine_life_requests_requested_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint media_deletion_attempts.media_deletion_attempts_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "media_deletion_attempts" DROP CONSTRAINT "media_deletion_attempts_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint private_person_photo_uploads.private_person_photo_uploads_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "private_person_photo_uploads" DROP CONSTRAINT "private_person_photo_uploads_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint processor_erasure_obligations.processor_erasure_obligations_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "processor_erasure_obligations" DROP CONSTRAINT "processor_erasure_obligations_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint processor_erasure_obligations.processor_erasure_obligations_kgvFHJwQGdT5_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "processor_erasure_obligations" DROP CONSTRAINT "processor_erasure_obligations_kgvFHJwQGdT5_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_items.gear_items_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_items" DROP CONSTRAINT "gear_items_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_gear_item_id_gear_items_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_gear_item_id_gear_items_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_fill_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_fill_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_released_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_released_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_service_events.gear_service_events_gear_item_id_gear_items_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_service_events" DROP CONSTRAINT "gear_service_events_gear_item_id_gear_items_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_service_events.gear_service_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_service_events" DROP CONSTRAINT "gear_service_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint prior_gear_assignments.prior_gear_assignments_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "prior_gear_assignments" DROP CONSTRAINT "prior_gear_assignments_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint prior_gear_assignments.prior_gear_assignments_gear_item_id_gear_items_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "prior_gear_assignments" DROP CONSTRAINT "prior_gear_assignments_gear_item_id_gear_items_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint rental_fit_profiles.rental_fit_profiles_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "rental_fit_profiles" DROP CONSTRAINT "rental_fit_profiles_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint rental_fit_profiles.rental_fit_profiles_needs_staff_fit_by_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "rental_fit_profiles" DROP CONSTRAINT "rental_fit_profiles_needs_staff_fit_by_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint rental_fit_profiles.rental_fit_profiles_fit_confirmed_by_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "rental_fit_profiles" DROP CONSTRAINT "rental_fit_profiles_fit_confirmed_by_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_addenda.incident_report_addenda_report_id_incident_reports_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_addenda" DROP CONSTRAINT "incident_report_addenda_report_id_incident_reports_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_addenda.incident_report_addenda_author_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_addenda" DROP CONSTRAINT "incident_report_addenda_author_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_people.incident_report_people_report_id_incident_reports_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_people" DROP CONSTRAINT "incident_report_people_report_id_incident_reports_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_people.incident_report_people_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_people" DROP CONSTRAINT "incident_report_people_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_people.incident_report_people_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_people" DROP CONSTRAINT "incident_report_people_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_dive_site_id_dive_sites_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_dive_site_id_dive_sites_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_filed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_filed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_IROSQXtmQ09n_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_IROSQXtmQ09n_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_missing_found_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_missing_found_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_reports.incident_reports_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_reports" DROP CONSTRAINT "incident_reports_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint integration_deliveries.integration_deliveries_integration_id_shop_integrations_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "integration_deliveries" DROP CONSTRAINT "integration_deliveries_integration_id_shop_integrations_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint integration_deliveries.integration_deliveries_event_id_integration_events_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "integration_deliveries" DROP CONSTRAINT "integration_deliveries_event_id_integration_events_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint integration_oauth_states.integration_oauth_states_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "integration_oauth_states" DROP CONSTRAINT "integration_oauth_states_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interest_replies.interest_replies_sent_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interest_replies" DROP CONSTRAINT "interest_replies_sent_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_course_id_courses_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_course_id_courses_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_promo_id_deals_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_promo_id_deals_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_charter_quoted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_charter_quoted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint inbound_messages.inbound_messages_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint inbound_messages.inbound_messages_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "inbound_messages" DROP CONSTRAINT "inbound_messages_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint notification_deliveries.notification_deliveries_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_deliveries_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint push_subscriptions.push_subscriptions_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "push_subscriptions" DROP CONSTRAINT "push_subscriptions_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_replies.staff_replies_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_replies" DROP CONSTRAINT "staff_replies_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_replies.staff_replies_sent_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_replies" DROP CONSTRAINT "staff_replies_sent_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_checkout_bookings.booking_checkout_bookings_checkout_id_booking_checkouts_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkout_bookings" DROP CONSTRAINT "booking_checkout_bookings_checkout_id_booking_checkouts_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_checkout_bookings.booking_checkout_bookings_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkout_bookings" DROP CONSTRAINT "booking_checkout_bookings_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_checkouts.booking_checkouts_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkouts" DROP CONSTRAINT "booking_checkouts_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_checkouts.booking_checkouts_deal_id_deals_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkouts" DROP CONSTRAINT "booking_checkouts_deal_id_deals_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_payment_events.booking_payment_events_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_payment_events" DROP CONSTRAINT "booking_payment_events_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint deals.deals_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "deals" DROP CONSTRAINT "deals_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_package_entitlements.dive_package_entitlements_package_id_dive_packages_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_package_entitlements" DROP CONSTRAINT "dive_package_entitlements_package_id_dive_packages_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_package_entitlements.dive_package_entitlements_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_package_entitlements" DROP CONSTRAINT "dive_package_entitlements_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_package_entitlements.dive_package_entitlements_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_package_entitlements" DROP CONSTRAINT "dive_package_entitlements_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_package_entitlements.dive_package_entitlements_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_package_entitlements" DROP CONSTRAINT "dive_package_entitlements_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_packages.dive_packages_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_packages" DROP CONSTRAINT "dive_packages_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint imported_payment_history.imported_payment_history_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "imported_payment_history" DROP CONSTRAINT "imported_payment_history_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint order_line_items.order_line_items_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "order_line_items" DROP CONSTRAINT "order_line_items_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint order_line_items.order_line_items_package_id_dive_packages_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "order_line_items" DROP CONSTRAINT "order_line_items_package_id_dive_packages_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint orders.orders_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "orders" DROP CONSTRAINT "orders_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint orders.orders_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "orders" DROP CONSTRAINT "orders_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint orders.orders_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "orders" DROP CONSTRAINT "orders_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint package_gifts.package_gifts_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "package_gifts" DROP CONSTRAINT "package_gifts_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint package_gifts.package_gifts_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "package_gifts" DROP CONSTRAINT "package_gifts_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_disputes.payment_disputes_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_disputes" DROP CONSTRAINT "payment_disputes_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_disputes.payment_disputes_checkout_id_booking_checkouts_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_disputes" DROP CONSTRAINT "payment_disputes_checkout_id_booking_checkouts_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_operation_intents.payment_operation_intents_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_operation_intents" DROP CONSTRAINT "payment_operation_intents_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_operation_intents.payment_operation_intents_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_operation_intents" DROP CONSTRAINT "payment_operation_intents_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_operation_intents.payment_operation_intents_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_operation_intents" DROP CONSTRAINT "payment_operation_intents_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_operation_intents.payment_operation_intents_checkout_id_booking_checkouts_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_operation_intents" DROP CONSTRAINT "payment_operation_intents_checkout_id_booking_checkouts_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint payment_operation_intents.payment_operation_intents_deal_id_deals_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "payment_operation_intents" DROP CONSTRAINT "payment_operation_intents_deal_id_deals_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint stripe_refund_failures.stripe_refund_failures_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "stripe_refund_failures" DROP CONSTRAINT "stripe_refund_failures_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint stripe_refund_failures.stripe_refund_failures_checkout_id_booking_checkouts_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "stripe_refund_failures" DROP CONSTRAINT "stripe_refund_failures_checkout_id_booking_checkouts_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint stripe_refund_failures.stripe_refund_failures_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "stripe_refund_failures" DROP CONSTRAINT "stripe_refund_failures_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint recap_photos.recap_photos_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "recap_photos" DROP CONSTRAINT "recap_photos_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint recap_photos.recap_photos_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "recap_photos" DROP CONSTRAINT "recap_photos_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint recap_pulses.recap_pulses_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "recap_pulses" DROP CONSTRAINT "recap_pulses_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint recap_pulses.recap_pulses_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "recap_pulses" DROP CONSTRAINT "recap_pulses_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint recap_pulses.recap_pulses_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "recap_pulses" DROP CONSTRAINT "recap_pulses_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint recap_pulses.recap_pulses_addressed_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "recap_pulses" DROP CONSTRAINT "recap_pulses_addressed_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint review_moderation_events.review_moderation_events_review_id_trip_reviews_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "review_moderation_events" DROP CONSTRAINT "review_moderation_events_review_id_trip_reviews_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint review_moderation_events.review_moderation_events_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "review_moderation_events" DROP CONSTRAINT "review_moderation_events_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint review_replies.review_replies_review_id_trip_reviews_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "review_replies" DROP CONSTRAINT "review_replies_review_id_trip_reviews_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint review_replies.review_replies_written_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "review_replies" DROP CONSTRAINT "review_replies_written_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_recap_photos.trip_recap_photos_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_recap_photos" DROP CONSTRAINT "trip_recap_photos_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_recap_photos.trip_recap_photos_uploaded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_recap_photos" DROP CONSTRAINT "trip_recap_photos_uploaded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_reviews.trip_reviews_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_reviews" DROP CONSTRAINT "trip_reviews_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_reviews.trip_reviews_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_reviews" DROP CONSTRAINT "trip_reviews_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_reviews.trip_reviews_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_reviews" DROP CONSTRAINT "trip_reviews_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_reviews.trip_reviews_crew_thanks_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_reviews" DROP CONSTRAINT "trip_reviews_crew_thanks_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_reviews.trip_reviews_crew_thanks_ruled_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_reviews" DROP CONSTRAINT "trip_reviews_crew_thanks_ruled_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_credit_entries.trip_credit_entries_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_credit_entries" DROP CONSTRAINT "trip_credit_entries_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_credit_entries.trip_credit_entries_actor_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_credit_entries" DROP CONSTRAINT "trip_credit_entries_actor_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint executed_dives.executed_dives_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "executed_dives" DROP CONSTRAINT "executed_dives_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint executed_dives.executed_dives_actual_site_id_dive_sites_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "executed_dives" DROP CONSTRAINT "executed_dives_actual_site_id_dive_sites_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint executed_dives.executed_dives_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "executed_dives" DROP CONSTRAINT "executed_dives_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint executed_dives.executed_dives_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "executed_dives" DROP CONSTRAINT "executed_dives_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_requirements.trip_requirements_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_requirements" DROP CONSTRAINT "trip_requirements_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_series_skips.trip_series_skips_series_id_trip_series_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_series_skips" DROP CONSTRAINT "trip_series_skips_series_id_trip_series_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_sightings.trip_sightings_trip_id_trips_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_sightings" DROP CONSTRAINT "trip_sightings_trip_id_trips_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_sightings.trip_sightings_dive_site_id_dive_sites_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_sightings" DROP CONSTRAINT "trip_sightings_dive_site_id_dive_sites_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_sightings.trip_sightings_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_sightings" DROP CONSTRAINT "trip_sightings_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_sightings.trip_sightings_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_sightings" DROP CONSTRAINT "trip_sightings_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trips.trips_series_id_trip_series_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trips" DROP CONSTRAINT "trips_series_id_trip_series_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trips.trips_course_id_courses_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trips" DROP CONSTRAINT "trips_course_id_courses_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trips.trips_course_teaching_note_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trips" DROP CONSTRAINT "trips_course_teaching_note_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_deliveries.waiver_deliveries_waiver_record_id_waiver_records_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_deliveries" DROP CONSTRAINT "waiver_deliveries_waiver_record_id_waiver_records_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_drafts.waiver_drafts_waiver_record_id_waiver_records_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_drafts" DROP CONSTRAINT "waiver_drafts_waiver_record_id_waiver_records_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_materiality_decisions.waiver_materiality_decisions_HD5Bu9IuOEoC_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_materiality_decisions" DROP CONSTRAINT "waiver_materiality_decisions_HD5Bu9IuOEoC_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_materiality_decisions.waiver_materiality_decisions_actor_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_materiality_decisions" DROP CONSTRAINT "waiver_materiality_decisions_actor_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_booking_id_bookings_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_booking_id_bookings_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_template_id_waiver_templates_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_template_id_waiver_templates_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_medical_cleared_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_medical_cleared_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_6ecGsdLDogQb_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_6ecGsdLDogQb_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_DMLfwgLsuWoJ_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_DMLfwgLsuWoJ_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_anonymized_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_anonymized_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_moved_from_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_moved_from_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_records.waiver_records_moved_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_records" DROP CONSTRAINT "waiver_records_moved_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_seal_acknowledgements.waiver_seal_acknowledgements_NN3djjfCQh3p_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_seal_acknowledgements" DROP CONSTRAINT "waiver_seal_acknowledgements_NN3djjfCQh3p_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_seal_acknowledgements.waiver_seal_acknowledgements_DlT31GsEUgIV_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_seal_acknowledgements" DROP CONSTRAINT "waiver_seal_acknowledgements_DlT31GsEUgIV_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint weekly_digest_sends.weekly_digest_sends_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "weekly_digest_sends" DROP CONSTRAINT "weekly_digest_sends_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_work_order_id_work_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_work_order_id_work_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_d071sGz7b9pz_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_d071sGz7b9pz_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_qCgVQSEJoKL1_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_qCgVQSEJoKL1_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_sent_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_sent_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_reminder_settings.customer_gear_reminder_settings_iDw4JOgthZ5q_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_reminder_settings" DROP CONSTRAINT "customer_gear_reminder_settings_iDw4JOgthZ5q_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_reminder_settings.customer_gear_reminder_settings_g1kkt2Hcr09S_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_reminder_settings" DROP CONSTRAINT "customer_gear_reminder_settings_g1kkt2Hcr09S_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_bills.work_order_bills_work_order_id_work_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_bills" DROP CONSTRAINT "work_order_bills_work_order_id_work_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_bills.work_order_bills_order_id_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_bills" DROP CONSTRAINT "work_order_bills_order_id_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_bills.work_order_bills_created_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_bills" DROP CONSTRAINT "work_order_bills_created_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_items.customer_gear_items_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_items" DROP CONSTRAINT "customer_gear_items_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_items.customer_gear_items_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_items" DROP CONSTRAINT "customer_gear_items_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_care.work_order_care_work_order_id_work_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_care" DROP CONSTRAINT "work_order_care_work_order_id_work_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_care.work_order_care_Io8cAocyVQ75_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_care" DROP CONSTRAINT "work_order_care_Io8cAocyVQ75_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_events.work_order_events_work_order_id_work_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_events" DROP CONSTRAINT "work_order_events_work_order_id_work_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_events.work_order_events_technician_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_events" DROP CONSTRAINT "work_order_events_technician_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_events.work_order_events_actor_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_events" DROP CONSTRAINT "work_order_events_actor_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_items.work_order_items_work_order_id_work_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_items" DROP CONSTRAINT "work_order_items_work_order_id_work_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_items.work_order_items_blltFGTz6mNk_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_items" DROP CONSTRAINT "work_order_items_blltFGTz6mNk_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_lines.work_order_lines_work_order_id_work_orders_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_lines" DROP CONSTRAINT "work_order_lines_work_order_id_work_orders_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_orders.work_orders_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_orders.work_orders_gear_item_id_gear_items_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_gear_item_id_gear_items_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_orders.work_orders_technician_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_technician_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_orders.work_orders_outcome_recorded_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_outcome_recorded_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_orders.work_orders_deleted_by_person_id_people_id_fkey: the same-shop key on this column holds the same parent and more; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_deleted_by_person_id_people_id_fkey";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint collection_entries.collection_entries_currency_check: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "collection_entries" DROP CONSTRAINT "collection_entries_currency_check";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint collection_entries.collection_entries_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "collection_entries" DROP CONSTRAINT "collection_entries_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_credit_entries.trip_credit_entries_currency: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_credit_entries" DROP CONSTRAINT "trip_credit_entries_currency";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_credit_entries.trip_credit_entries_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_credit_entries" DROP CONSTRAINT "trip_credit_entries_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_assignments.trip_assignments_shop_present: the column becomes NOT NULL in this migration; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_assignments" DROP CONSTRAINT "trip_assignments_shop_present";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint pricing_volume_statements.pricing_volume_statements_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pricing_volume_statements" DROP CONSTRAINT "pricing_volume_statements_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint shops.shops_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "shops" DROP CONSTRAINT "shops_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint interests.interests_charter_quote_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" DROP CONSTRAINT "interests_charter_quote_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_payment_events.booking_payment_events_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_payment_events" DROP CONSTRAINT "booking_payment_events_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_checkouts.booking_checkouts_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkouts" DROP CONSTRAINT "booking_checkouts_currency_known";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint orders.orders_currency_known: the column becomes the currency_code enum in this migration, which holds the list by type; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "orders" DROP CONSTRAINT "orders_currency_known";--> statement-breakpoint
DROP VIEW "booking_payments";--> statement-breakpoint
DROP VIEW "fare_checkouts";--> statement-breakpoint
DROP VIEW "tip_checkouts";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint collection_entries.collection_entries_shop_currency_fk: both sides change type together, so the key steps aside and returns at the end of this migration; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "collection_entries" DROP CONSTRAINT "collection_entries_shop_currency_fk";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_payment_events.booking_payment_events_shop_currency_fk: both sides change type together, so the key steps aside and returns at the end of this migration; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_payment_events" DROP CONSTRAINT "booking_payment_events_shop_currency_fk";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_checkouts.booking_checkouts_shop_currency_fk: both sides change type together, so the key steps aside and returns at the end of this migration; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkouts" DROP CONSTRAINT "booking_checkouts_shop_currency_fk";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint orders.orders_shop_currency_fk: both sides change type together, so the key steps aside and returns at the end of this migration; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "orders" DROP CONSTRAINT "orders_shop_currency_fk";--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_credit_entries.trip_credit_entries_shop_currency_fk: both sides change type together, so the key steps aside and returns at the end of this migration; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_credit_entries" DROP CONSTRAINT "trip_credit_entries_shop_currency_fk";--> statement-breakpoint
-- diveday:allow-destructive alter-column-type collection_entries.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "collection_entries" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive drop-default pricing_volume_statements.currency: the default is put back as an enum value two statements on; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pricing_volume_statements" ALTER COLUMN "currency" DROP DEFAULT;--> statement-breakpoint
-- diveday:allow-destructive alter-column-type pricing_volume_statements.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pricing_volume_statements" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
ALTER TABLE "pricing_volume_statements" ALTER COLUMN "currency" SET DEFAULT 'usd'::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive drop-default shops.currency: the default is put back as an enum value two statements on; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "shops" ALTER COLUMN "currency" DROP DEFAULT;--> statement-breakpoint
-- diveday:allow-destructive alter-column-type shops.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "shops" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
ALTER TABLE "shops" ALTER COLUMN "currency" SET DEFAULT 'usd'::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive alter-column-type interests.charter_quote_currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "interests" ALTER COLUMN "charter_quote_currency" SET DATA TYPE "currency_code" USING "charter_quote_currency"::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive alter-column-type booking_checkouts.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_checkouts" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive alter-column-type booking_payment_events.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_payment_events" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive alter-column-type orders.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "orders" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
-- diveday:allow-destructive alter-column-type trip_credit_entries.currency: text held to the currency list by a CHECK becomes the currency_code enum itself; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_credit_entries" ALTER COLUMN "currency" SET DATA TYPE "currency_code" USING "currency"::"currency_code";--> statement-breakpoint
ALTER TABLE "collection_entries" ADD CONSTRAINT "collection_entries_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "booking_payment_events" ADD CONSTRAINT "booking_payment_events_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "booking_checkouts" ADD CONSTRAINT "booking_checkouts_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
ALTER TABLE "trip_credit_entries" ADD CONSTRAINT "trip_credit_entries_shop_currency_fk" FOREIGN KEY ("shop_id","currency") REFERENCES "shops"("id","currency");--> statement-breakpoint
CREATE VIEW "booking_payments" AS (select distinct on (shop_id, booking_id) id, shop_id, booking_id, status, amount_cents, currency, provider, provider_ref, note, method, recorded_by_person_id, occurred_at as updated_at, created_at, manual_held_cents from booking_payment_events order by shop_id, booking_id, occurred_at desc, seq desc);--> statement-breakpoint
CREATE VIEW "fare_checkouts" AS (select "id", "shop_id", "trip_id", "status", "purpose", "stripe_account_id", "stripe_session_id", "stripe_customer_id", "checkout_url", "customer_email", "abandoned_recovery_sent_at", "deal_id", "promo_code", "applied_discount_percent", "applied_discount_cents", "discount_off_cents", "currency", "amount_per_diver_cents", "total_cents", "pass_through_cents", "tax_enabled", "tax_cents", "settled_total_cents", "collection_needs_review", "is_deposit", "expires_at", "completed_at", "async_payment_failed_at", "stripe_payment_intent_id", "refunded_cents", "paid_after_close_at", "paid_after_close_cents", "created_at" from "booking_checkouts" where "booking_checkouts"."purpose" = 'fare');--> statement-breakpoint
CREATE VIEW "tip_checkouts" AS (select "id", "shop_id", "trip_id", "status", "purpose", "stripe_account_id", "stripe_session_id", "stripe_customer_id", "checkout_url", "customer_email", "abandoned_recovery_sent_at", "deal_id", "promo_code", "applied_discount_percent", "applied_discount_cents", "discount_off_cents", "currency", "amount_per_diver_cents", "total_cents", "pass_through_cents", "tax_enabled", "tax_cents", "settled_total_cents", "collection_needs_review", "is_deposit", "expires_at", "completed_at", "async_payment_failed_at", "stripe_payment_intent_id", "refunded_cents", "paid_after_close_at", "paid_after_close_cents", "created_at" from "booking_checkouts" where "booking_checkouts"."purpose" = 'tip');--> statement-breakpoint
-- diveday:allow-destructive set-not-null trip_assignments.shop_id: every row is filled by 20261211224325 before this and every writer names the shop; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_assignments" ALTER COLUMN "shop_id" SET NOT NULL;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint activity_events.activity_events_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "activity_events" DROP CONSTRAINT "activity_events_trip_id_fk", ADD CONSTRAINT "activity_events_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint dive_not_made_events.dive_not_made_events_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "dive_not_made_events" DROP CONSTRAINT "dive_not_made_events_trip_id_fk", ADD CONSTRAINT "dive_not_made_events_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint form_drafts.form_drafts_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "form_drafts" DROP CONSTRAINT "form_drafts_person_id_fk", ADD CONSTRAINT "form_drafts_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint internal_notes.internal_notes_booking_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "internal_notes" DROP CONSTRAINT "internal_notes_booking_id_fk", ADD CONSTRAINT "internal_notes_booking_id_fk" FOREIGN KEY ("shop_id","booking_id") REFERENCES "bookings"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint today_read_marks.today_read_marks_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "today_read_marks" DROP CONSTRAINT "today_read_marks_person_id_fk", ADD CONSTRAINT "today_read_marks_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_change_events.trip_change_events_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_change_events" DROP CONSTRAINT "trip_change_events_trip_id_fk", ADD CONSTRAINT "trip_change_events_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_read_marks.trip_read_marks_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_read_marks" DROP CONSTRAINT "trip_read_marks_trip_id_fk", ADD CONSTRAINT "trip_read_marks_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_read_marks.trip_read_marks_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_read_marks" DROP CONSTRAINT "trip_read_marks_person_id_fk", ADD CONSTRAINT "trip_read_marks_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_stage_events.trip_stage_events_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_stage_events" DROP CONSTRAINT "trip_stage_events_trip_id_fk", ADD CONSTRAINT "trip_stage_events_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_help_requests.trip_help_requests_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_help_requests" DROP CONSTRAINT "trip_help_requests_trip_id_fk", ADD CONSTRAINT "trip_help_requests_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_help_requests.trip_help_requests_booking_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_help_requests" DROP CONSTRAINT "trip_help_requests_booking_id_fk", ADD CONSTRAINT "trip_help_requests_booking_id_fk" FOREIGN KEY ("shop_id","booking_id") REFERENCES "bookings"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dive_profiles.computer_dive_profiles_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dive_profiles" DROP CONSTRAINT "computer_dive_profiles_person_id_fk", ADD CONSTRAINT "computer_dive_profiles_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dives.computer_dives_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dives" DROP CONSTRAINT "computer_dives_person_id_fk", ADD CONSTRAINT "computer_dives_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_import_batches.computer_import_batches_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_import_batches" DROP CONSTRAINT "computer_import_batches_person_id_fk", ADD CONSTRAINT "computer_import_batches_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint course_session_progress.course_session_progress_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "course_session_progress" DROP CONSTRAINT "course_session_progress_person_id_fk", ADD CONSTRAINT "course_session_progress_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_away_acknowledgements.crew_away_acknowledgements_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_away_acknowledgements" DROP CONSTRAINT "crew_away_acknowledgements_person_id_fk", ADD CONSTRAINT "crew_away_acknowledgements_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_away_acknowledgements.crew_away_acknowledgements_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_away_acknowledgements" DROP CONSTRAINT "crew_away_acknowledgements_trip_id_fk", ADD CONSTRAINT "crew_away_acknowledgements_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_notices.crew_notices_trip_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_notices" DROP CONSTRAINT "crew_notices_trip_id_fk", ADD CONSTRAINT "crew_notices_trip_id_fk" FOREIGN KEY ("shop_id","trip_id") REFERENCES "trips"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint crew_notices.crew_notices_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "crew_notices" DROP CONSTRAINT "crew_notices_person_id_fk", ADD CONSTRAINT "crew_notices_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_arrival_events.booking_arrival_events_booking_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_arrival_events" DROP CONSTRAINT "booking_arrival_events_booking_id_fk", ADD CONSTRAINT "booking_arrival_events_booking_id_fk" FOREIGN KEY ("shop_id","booking_id") REFERENCES "bookings"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_booking_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_booking_id_fk", ADD CONSTRAINT "gear_reservations_booking_id_fk" FOREIGN KEY ("shop_id","booking_id") REFERENCES "bookings"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint integration_oauth_states.integration_oauth_states_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "integration_oauth_states" DROP CONSTRAINT "integration_oauth_states_person_id_fk", ADD CONSTRAINT "integration_oauth_states_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint push_subscriptions.push_subscriptions_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "push_subscriptions" DROP CONSTRAINT "push_subscriptions_person_id_fk", ADD CONSTRAINT "push_subscriptions_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint booking_payment_events.booking_payment_events_booking_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "booking_payment_events" DROP CONSTRAINT "booking_payment_events_booking_id_fk", ADD CONSTRAINT "booking_payment_events_booking_id_fk" FOREIGN KEY ("shop_id","booking_id") REFERENCES "bookings"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint weekly_digest_sends.weekly_digest_sends_person_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "weekly_digest_sends" DROP CONSTRAINT "weekly_digest_sends_person_id_fk", ADD CONSTRAINT "weekly_digest_sends_person_id_fk" FOREIGN KEY ("shop_id","person_id") REFERENCES "people"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint claude_call_content.claude_call_content_usage_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "claude_call_content" DROP CONSTRAINT "claude_call_content_usage_id_fk", ADD CONSTRAINT "claude_call_content_usage_id_fk" FOREIGN KEY ("shop_id","usage_id") REFERENCES "claude_usage"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint certification_junior_reviews.certification_junior_reviews_certification_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "certification_junior_reviews" DROP CONSTRAINT "certification_junior_reviews_certification_id_fk", ADD CONSTRAINT "certification_junior_reviews_certification_id_fk" FOREIGN KEY ("shop_id","certification_id") REFERENCES "cards"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dive_profiles.computer_dive_profiles_dive_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dive_profiles" DROP CONSTRAINT "computer_dive_profiles_dive_id_fk", ADD CONSTRAINT "computer_dive_profiles_dive_id_fk" FOREIGN KEY ("shop_id","dive_id") REFERENCES "computer_dives"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint computer_dives.computer_dives_batch_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "computer_dives" DROP CONSTRAINT "computer_dives_batch_id_fk", ADD CONSTRAINT "computer_dives_batch_id_fk" FOREIGN KEY ("shop_id","batch_id") REFERENCES "computer_import_batches"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint staff_credential_history.staff_credential_history_credential_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "staff_credential_history" DROP CONSTRAINT "staff_credential_history_credential_id_fk", ADD CONSTRAINT "staff_credential_history_credential_id_fk" FOREIGN KEY ("shop_id","credential_id") REFERENCES "staff_credentials"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint pre_departure_check_events.pre_departure_check_events_checklist_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "pre_departure_check_events" DROP CONSTRAINT "pre_departure_check_events_checklist_item_id_fk", ADD CONSTRAINT "pre_departure_check_events_checklist_item_id_fk" FOREIGN KEY ("shop_id","checklist_item_id") REFERENCES "pre_departure_checklist_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint trip_blowout_divers.trip_blowout_divers_blowout_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "trip_blowout_divers" DROP CONSTRAINT "trip_blowout_divers_blowout_id_fk", ADD CONSTRAINT "trip_blowout_divers_blowout_id_fk" FOREIGN KEY ("shop_id","blowout_id") REFERENCES "trip_blowouts"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_reservations.gear_reservations_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_reservations" DROP CONSTRAINT "gear_reservations_gear_item_id_fk", ADD CONSTRAINT "gear_reservations_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint gear_service_events.gear_service_events_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "gear_service_events" DROP CONSTRAINT "gear_service_events_gear_item_id_fk", ADD CONSTRAINT "gear_service_events_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_addenda.incident_report_addenda_report_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_addenda" DROP CONSTRAINT "incident_report_addenda_report_id_fk", ADD CONSTRAINT "incident_report_addenda_report_id_fk" FOREIGN KEY ("shop_id","report_id") REFERENCES "incident_reports"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint incident_report_people.incident_report_people_report_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "incident_report_people" DROP CONSTRAINT "incident_report_people_report_id_fk", ADD CONSTRAINT "incident_report_people_report_id_fk" FOREIGN KEY ("shop_id","report_id") REFERENCES "incident_reports"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint integration_deliveries.integration_deliveries_event_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "integration_deliveries" DROP CONSTRAINT "integration_deliveries_event_id_fk", ADD CONSTRAINT "integration_deliveries_event_id_fk" FOREIGN KEY ("shop_id","event_id") REFERENCES "integration_events"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint integration_deliveries.integration_deliveries_integration_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "integration_deliveries" DROP CONSTRAINT "integration_deliveries_integration_id_fk", ADD CONSTRAINT "integration_deliveries_integration_id_fk" FOREIGN KEY ("shop_id","integration_id") REFERENCES "shop_integrations"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint safety_drill_participants.safety_drill_participants_drill_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "safety_drill_participants" DROP CONSTRAINT "safety_drill_participants_drill_id_fk", ADD CONSTRAINT "safety_drill_participants_drill_id_fk" FOREIGN KEY ("shop_id","drill_id") REFERENCES "safety_drills"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint waiver_drafts.waiver_drafts_waiver_record_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "waiver_drafts" DROP CONSTRAINT "waiver_drafts_waiver_record_id_fk", ADD CONSTRAINT "waiver_drafts_waiver_record_id_fk" FOREIGN KEY ("shop_id","waiver_record_id") REFERENCES "waiver_records"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_customer_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_customer_gear_item_id_fk", ADD CONSTRAINT "customer_gear_notices_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_work_order_event_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_work_order_event_id_fk", ADD CONSTRAINT "customer_gear_notices_work_order_event_id_fk" FOREIGN KEY ("shop_id","work_order_event_id") REFERENCES "work_order_events"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_notices.customer_gear_notices_work_order_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_notices" DROP CONSTRAINT "customer_gear_notices_work_order_id_fk", ADD CONSTRAINT "customer_gear_notices_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint customer_gear_reminder_settings.customer_gear_reminder_settings_customer_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "customer_gear_reminder_settings" DROP CONSTRAINT "customer_gear_reminder_settings_customer_gear_item_id_fk", ADD CONSTRAINT "customer_gear_reminder_settings_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_bills.work_order_bills_work_order_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_bills" DROP CONSTRAINT "work_order_bills_work_order_id_fk", ADD CONSTRAINT "work_order_bills_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_care.work_order_care_customer_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_care" DROP CONSTRAINT "work_order_care_customer_gear_item_id_fk", ADD CONSTRAINT "work_order_care_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_care.work_order_care_work_order_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_care" DROP CONSTRAINT "work_order_care_work_order_id_fk", ADD CONSTRAINT "work_order_care_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_events.work_order_events_work_order_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_events" DROP CONSTRAINT "work_order_events_work_order_id_fk", ADD CONSTRAINT "work_order_events_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_items.work_order_items_customer_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_items" DROP CONSTRAINT "work_order_items_customer_gear_item_id_fk", ADD CONSTRAINT "work_order_items_customer_gear_item_id_fk" FOREIGN KEY ("shop_id","customer_gear_item_id") REFERENCES "customer_gear_items"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_items.work_order_items_work_order_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_items" DROP CONSTRAINT "work_order_items_work_order_id_fk", ADD CONSTRAINT "work_order_items_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_order_lines.work_order_lines_work_order_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_order_lines" DROP CONSTRAINT "work_order_lines_work_order_id_fk", ADD CONSTRAINT "work_order_lines_work_order_id_fk" FOREIGN KEY ("shop_id","work_order_id") REFERENCES "work_orders"("shop_id","id") ON DELETE CASCADE;--> statement-breakpoint
-- diveday:allow-destructive drop-constraint work_orders.work_orders_gear_item_id_fk: re-added in this same statement with the cascade the single-column key carried; pre-pilot, no users, H-20260815-no-legacy
ALTER TABLE "work_orders" DROP CONSTRAINT "work_orders_gear_item_id_fk", ADD CONSTRAINT "work_orders_gear_item_id_fk" FOREIGN KEY ("shop_id","gear_item_id") REFERENCES "gear_items"("shop_id","id") ON DELETE CASCADE;