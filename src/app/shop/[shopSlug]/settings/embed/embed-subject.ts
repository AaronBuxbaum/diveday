import type { EmbedKind } from "@/lib/public-site/embed-snippets";

/** What is embedded, and the one departure (by id) or course (by slug) it shows, or all of them. */
export type EmbedSubject = { kind: EmbedKind; show: string };

/** Departure ids and course slugs share a selector; crossing the boundary clears the choice. */
export function withKind({ kind, show }: EmbedSubject, next: EmbedKind): EmbedSubject {
  return { kind: next, show: (next === "courses") === (kind === "courses") ? show : "" };
}
