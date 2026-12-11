-- diveday:allow-destructive drop-column shop_contact_email_confirmation_tokens.superseded_at: a resend now adds a link instead of superseding the outstanding one; pre-pilot, no users (H-20260815-no-legacy)
ALTER TABLE "shop_contact_email_confirmation_tokens" DROP COLUMN "superseded_at";
