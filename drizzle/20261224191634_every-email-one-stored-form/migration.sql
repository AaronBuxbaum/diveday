ALTER TABLE "bookings" ADD CONSTRAINT "bookings_delivery_email_canonical" CHECK ("delivery_email" = lower(btrim("delivery_email")));--> statement-breakpoint
ALTER TABLE "capabilities" ADD CONSTRAINT "capabilities_sent_to_canonical" CHECK ("sent_to" = lower(btrim("sent_to")));--> statement-breakpoint
ALTER TABLE "setup_requests" ADD CONSTRAINT "setup_requests_email_canonical" CHECK ("email" = lower(btrim("email")));--> statement-breakpoint
ALTER TABLE "group_list_divers" ADD CONSTRAINT "group_list_divers_email_canonical" CHECK ("email" = lower(btrim("email")));--> statement-breakpoint
ALTER TABLE "group_lists" ADD CONSTRAINT "group_lists_leader_email_canonical" CHECK ("leader_email" = lower(btrim("leader_email")));--> statement-breakpoint
ALTER TABLE "group_lists" ADD CONSTRAINT "group_lists_boat_email_canonical" CHECK ("boat_email" = lower(btrim("boat_email")));--> statement-breakpoint
ALTER TABLE "interest_replies" ADD CONSTRAINT "interest_replies_to_address_canonical" CHECK (position('@' in "to_address") = 0 or "to_address" = lower(btrim("to_address")));--> statement-breakpoint
ALTER TABLE "interests" ADD CONSTRAINT "interests_email_canonical" CHECK ("email" = lower(btrim("email")));--> statement-breakpoint
ALTER TABLE "email_bounces" ADD CONSTRAINT "email_bounces_recipient_canonical" CHECK ("recipient" = lower(btrim("recipient")));--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_from_address_canonical" CHECK (position('@' in "from_address") = 0 or "from_address" = lower(btrim("from_address")));--> statement-breakpoint
ALTER TABLE "notification_send_queue" ADD CONSTRAINT "notification_send_queue_recipient_email_canonical" CHECK ("recipient_email" = lower(btrim("recipient_email")));--> statement-breakpoint
ALTER TABLE "notification_send_queue" ADD CONSTRAINT "notification_send_queue_subject_email_canonical" CHECK ("subject_email" = lower(btrim("subject_email")));--> statement-breakpoint
ALTER TABLE "shop_contact_email_confirmation_tokens" ADD CONSTRAINT "shop_contact_email_confirmation_tokens_email_canonical" CHECK ("email" = lower(btrim("email")));--> statement-breakpoint
ALTER TABLE "staff_replies" ADD CONSTRAINT "staff_replies_to_address_canonical" CHECK (position('@' in "to_address") = 0 or "to_address" = lower(btrim("to_address")));--> statement-breakpoint
ALTER TABLE "waiver_records" ADD CONSTRAINT "waiver_records_guardian_email_canonical" CHECK ("guardian_email" = lower(btrim("guardian_email")));