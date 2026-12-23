import { and, eq, inArray, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { courses, diveSites, shopTextTranslations, trips } from "@/db/schema";
import {
  isTranslatable,
  sourceDigest,
  TRANSLATION_MAX_LENGTH,
  type TranslatableKind,
} from "@/lib/ai/assists/shop-translate";
import { nowDate } from "@/lib/time/clock";

/**
 * A shop's own words in Spanish (`shop_text_translations`). Read by the diver
 * pages when the reader's language is Spanish, and only while the original's
 * words are the ones that were translated.
 */

const TRANSLATION_LOCALE = "es-ES";

type Subject = { kind: TranslatableKind; id: string; field: string };

/** The stored Spanish for each subject, keyed `id:field`, whatever its digest. */
export async function readTranslations(
  db: DbExecutor,
  shopId: string,
  kind: TranslatableKind,
  ids: readonly string[],
  locale: string = TRANSLATION_LOCALE,
): Promise<Map<string, { text: string; sourceDigest: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      subjectId: shopTextTranslations.subjectId,
      field: shopTextTranslations.field,
      text: shopTextTranslations.text,
      sourceDigest: shopTextTranslations.sourceDigest,
    })
    .from(shopTextTranslations)
    .where(
      and(
        eq(shopTextTranslations.shopId, shopId),
        eq(shopTextTranslations.subjectKind, kind),
        eq(shopTextTranslations.locale, locale),
        inArray(shopTextTranslations.subjectId, [...ids]),
      ),
    );
  return new Map(
    rows.flatMap((row) =>
      row.text
        ? [[`${row.subjectId}:${row.field}`, { text: row.text, sourceDigest: row.sourceDigest }]]
        : [],
    ),
  );
}

/**
 * The words a reader sees: the translation when the reader's language has one
 * and it still matches the original, otherwise the original.
 */
export function translatedOr(
  translations: ReadonlyMap<string, { text: string; sourceDigest: string }>,
  id: string,
  field: string,
  original: string | null,
): string | null {
  if (!original?.trim()) return original;
  const stored = translations.get(`${id}:${field}`);
  return stored && stored.sourceDigest === sourceDigest(original) ? stored.text : original;
}

/** Whether a reader in `locale` reads translations at all. */
export function readsTranslations(locale: string, shopLocale: string): boolean {
  return locale.toLowerCase().startsWith("es") && !shopLocale.toLowerCase().startsWith("es");
}

/**
 * Saves the shop's Spanish for one field, pinned to the original it
 * translates. An empty box stores null.
 *
 * `translatedFrom` is the digest of the English the box's Spanish was written
 * from: the saved row's, or the draft's that filled the box. Empty means the
 * staffer wrote the words themselves in this edit. A box holding Spanish of an
 * original that has since changed is refused (`stale`), so pressing Save does
 * not re-pin old Spanish to new English and hide a sentence the owner just
 * added (dive-domain copy review, B1). `refused` is a field outside the list
 * or text too long.
 */
export async function recordTranslation(
  db: AppDb,
  shopId: string,
  subject: Subject,
  input: { text: string; original: string; translatedFrom: string },
): Promise<"saved" | "stale" | "refused"> {
  if (!isTranslatable(subject.kind, subject.field)) return "refused";
  const text = input.text.trim();
  if (text.length > TRANSLATION_MAX_LENGTH) return "refused";
  const current = sourceDigest(input.original);
  if (text && input.translatedFrom && input.translatedFrom !== current) return "stale";
  const now = nowDate();
  const values = {
    shopId,
    subjectKind: subject.kind,
    subjectId: subject.id,
    field: subject.field,
    locale: TRANSLATION_LOCALE,
    text: text || null,
    sourceDigest: current,
    createdAt: now,
    updatedAt: now,
  };
  await db
    .insert(shopTextTranslations)
    .values(values)
    .onConflictDoUpdate({
      target: [
        shopTextTranslations.shopId,
        shopTextTranslations.subjectKind,
        shopTextTranslations.subjectId,
        shopTextTranslations.field,
        shopTextTranslations.locale,
      ],
      set: { text: values.text, sourceDigest: values.sourceDigest, updatedAt: now },
    });
  return "saved";
}

/**
 * Forgets the Spanish of a subject that is going (a removed departure, a
 * deleted dive site). A translation has no foreign key to its subject, so
 * each delete path calls this in the same transaction (security review L3,
 * N3): the shop's words about a thing it removed are not kept on.
 */
export async function forgetTranslationsOf(
  db: DbExecutor,
  shopId: string,
  kind: TranslatableKind,
  id: string,
): Promise<void> {
  await db
    .delete(shopTextTranslations)
    .where(
      and(
        eq(shopTextTranslations.shopId, shopId),
        eq(shopTextTranslations.subjectKind, kind),
        eq(shopTextTranslations.subjectId, id),
      ),
    );
}

/**
 * The original words of one translatable field, read in this shop only, or
 * null when the shop has no such live record. Every write of a translation
 * pins to this, never to text a form posted.
 */
export async function translatableOriginal(
  db: AppDb,
  shopId: string,
  kind: TranslatableKind,
  id: string,
  field: string,
): Promise<string | null> {
  if (!isTranslatable(kind, field)) return null;
  if (kind === "trip") {
    const [row] = await db
      .select({ description: trips.description })
      .from(trips)
      .where(and(eq(trips.id, id), eq(trips.shopId, shopId)))
      .limit(1);
    return row ? (row.description ?? "") : null;
  }
  if (kind === "course") {
    const [row] = await db
      .select({ summary: courses.summary })
      .from(courses)
      .where(and(eq(courses.id, id), eq(courses.shopId, shopId)))
      .limit(1);
    return row ? (row.summary ?? "") : null;
  }
  const [row] = await db
    .select({
      description: diveSites.description,
      marineLifeDescription: diveSites.marineLifeDescription,
    })
    .from(diveSites)
    .where(and(eq(diveSites.id, id), eq(diveSites.shopId, shopId), isNull(diveSites.deletedAt)))
    .limit(1);
  if (!row) return null;
  return (field === "marineLifeDescription" ? row.marineLifeDescription : row.description) ?? "";
}

/**
 * A record with its translatable fields as a reader in `locale` should see
 * them: the shop's saved Spanish where the reader reads Spanish, the shop
 * writes in another language and the Spanish still matches the original;
 * the original otherwise. One read for all the fields.
 */
export async function withTranslatedFields<T extends { id: string }, F extends keyof T & string>(
  db: DbExecutor,
  {
    shop,
    locale,
    kind,
    row,
    fields,
  }: {
    shop: { id: string; defaultLocale: string };
    locale: string;
    kind: TranslatableKind;
    row: T;
    fields: readonly F[];
  },
): Promise<T> {
  if (!readsTranslations(locale, shop.defaultLocale)) return row;
  const stored = await readTranslations(db, shop.id, kind, [row.id]);
  if (stored.size === 0) return row;
  const next = { ...row };
  for (const field of fields) {
    const original = row[field];
    if (typeof original === "string") {
      next[field] = translatedOr(stored, row.id, field, original) as T[F];
    }
  }
  return next;
}
