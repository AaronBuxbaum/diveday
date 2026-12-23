import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";

/** What stops a request from being answerable: nothing to dive, or nobody to reply to. */
export type MissingAnswer = "interest" | "contact";

/** Every answer the composer holds, without the ones left blank. */
export function givenAnswers(form: FormData): FormData {
  const given = new FormData();
  for (const [name, value] of form) if (value !== "") given.append(name, value);
  return given;
}

export function missingAnswers(answers: FormData, askInterest: boolean): MissingAnswer[] {
  const says = (name: string) => Boolean(String(answers.get(name) ?? "").trim());
  const missing: MissingAnswer[] = [];
  if (askInterest && !says("interest")) missing.push("interest");
  if (!says("email") && !says("phone")) missing.push("contact");
  return missing;
}

/** URL context only prefills a request; it never identifies or reserves anyone. */
export function groupRequestFields(
  search: string,
  offerCharter: boolean,
): Record<string, string> | null {
  const query = new URLSearchParams(search);
  const trip = query.get("groupTrip")?.trim().slice(0, 120);
  if (!trip) return null;
  const date = query.get("groupDate");
  const count = Number(query.get("groupSize"));
  return {
    interest: trip,
    ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { preferredDate: date } : {}),
    ...(Number.isInteger(count) && count >= 1 && count <= MAX_PUBLIC_PARTY_SIZE
      ? { divers: String(count) }
      : {}),
    ...(offerCharter ? { charter: "true" } : {}),
  };
}
