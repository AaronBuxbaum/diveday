import { z } from "zod";

const stored = z.string().trim().toLowerCase().brand<"Email">();

/** An address in the one form `people.email` and `user_accounts.email` hold (their CHECKs say so). */
export type Email = z.infer<typeof stored>;

/** Changes the form only: a string that is no address comes back as one that matches nobody. */
export function toEmail(raw: string): Email {
  return stored.parse(raw);
}

export function toEmailOrNull(raw: string | null | undefined): Email | null {
  return raw?.trim() ? toEmail(raw) : null;
}
