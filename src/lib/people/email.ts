import type { z } from "zod";

/** An address in the one form every email column holds (`emailCheck`, `src/db/schema/email-check.ts`). */
export type Email = string & z.$brand<"Email">;

const folded = (raw: string) => raw.trim().toLowerCase();
const isEmail = (text: string): text is Email => text === folded(text);

/** Changes the form only: a string that is no address comes back as one that matches nobody. */
export function toEmail(raw: string): Email {
  const text = folded(raw);
  if (!isEmail(text)) throw new Error("lower-casing twice changed an address");
  return text;
}

export function toEmailOrNull(raw: string | null | undefined): Email | null {
  return raw?.trim() ? toEmail(raw) : null;
}

export function toContactAddress(raw: string): string {
  return raw.includes("@") ? toEmail(raw) : raw;
}
