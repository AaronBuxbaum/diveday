"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { requestMarineLifeSpecies } from "@/app/actions/marine-life-request";
import { EmptyState } from "@/components/EmptyState";
import { RepeatingItemCard, repeatingItemRemoveClass } from "@/components/editor/RepeatingItemCard";
import { StoredPhoto } from "@/components/StoredPhoto";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_SITE_CREATURES } from "@/lib/sites/dive-site-field-guide";

/** One catalog species as the picker needs it, already in the reader's language. */
export type FieldGuideCatalogEntry = {
  slug: string;
  name: string;
  scientificName: string;
  kind: string;
  description: string;
  imageUrl: string;
};

/**
 * The site's field guide: which faces a diver might meet here, in the order the
 * briefing shows them.
 *
 * **A selection, not a text form.** The shop chooses species and orders them;
 * the name, the category, the sentence and the "how to actually see one" tip
 * are DiveDay's, written once in every language and resolved for whoever is
 * reading (ADR 20260813-marine-life-is-diveday-copy), so a Spanish-speaking shop
 * never publishes an English field guide inside a Spanish briefing.
 *
 * So the card below is a **preview**, deliberately: it shows the staffer the
 * words a diver will read, in the staffer's own language, and there is nothing
 * to type. What a shop wants to say in its own voice about this particular reef
 * goes in the site's own fields — the dive plan, the fit note, the tips heading
 * — which are still entirely the shop's.
 *
 * A native `<datalist>` rather than a hand-built combobox: it is a real
 * autocomplete on every platform, it keyboard-navigates and announces itself
 * without a line of ARIA, and it degrades to a plain text box before hydration
 * — where "type a name and press Add" still works.
 */
export function FieldGuideEditor({
  initialSlugs,
  catalog,
  siteId,
}: {
  initialSlugs: string[];
  catalog: FieldGuideCatalogEntry[];
  /** Which site is being written, for the request's own context. Null on a new one. */
  siteId?: string | null;
}) {
  const t = useStaffTranslations();
  const [chosen, setChosen] = useState<string[]>(initialSlugs);
  const [query, setQuery] = useState("");
  const [missed, setMissed] = useState(false);
  const [requested, setRequested] = useState<string | null>(null);
  const listId = useId();
  const full = chosen.length >= MAX_SITE_CREATURES;
  // Memoized on the catalog rather than rebuilt per render: this component re-renders on every
  // keystroke in the search box, and the catalog is 93 entries that never change during a session.
  const bySlug = useMemo(() => new Map(catalog.map((entry) => [entry.slug, entry])), [catalog]);

  const move = (index: number, delta: number) =>
    setChosen((current) => {
      const target = index + delta;
      const moved = current[index];
      if (!moved || target < 0 || target >= current.length) return current;
      const next = [...current];
      next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });

  /** Add whatever is in the box, by common name or by Latin binomial. */
  function addFromQuery() {
    const typed = query.trim();
    if (!typed || full) return;
    const match = catalog.find(
      (entry) =>
        entry.name.toLowerCase() === typed.toLowerCase() ||
        entry.scientificName.toLowerCase() === typed.toLowerCase(),
    );
    if (!match) {
      setMissed(true);
      return;
    }
    setMissed(false);
    setQuery("");
    if (chosen.includes(match.slug)) return;
    setChosen((current) => [...current, match.slug]);
  }

  return (
    // No box and no legend of its own: the picker is the body of the form's
    // "Field guide" section, which carries the name and the sentence under it
    // (ADR 20260827-the-shops-shelves, the long-form editor pattern).
    <div>
      <input type="hidden" name="creatures" value={JSON.stringify(chosen)} />

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <Field label={t("diveSites.form.fieldGuide.searchLabel")} className="flex-1 sm:min-w-56">
          <input
            list={listId}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setMissed(false);
              setRequested(null);
            }}
            // Enter inside a datalist box would otherwise submit the whole
            // briefing — a species picker is not a save button.
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              addFromQuery();
            }}
            maxLength={80}
            placeholder={t("diveSites.form.fieldGuide.searchPlaceholder")}
            disabled={full}
            aria-invalid={missed || undefined}
            className={controlClass}
          />
        </Field>
        <datalist id={listId}>
          {catalog.map((entry) => (
            <option key={entry.slug} value={entry.name}>
              {entry.scientificName}
            </option>
          ))}
        </datalist>
        <button
          type="button"
          onClick={addFromQuery}
          disabled={full || query.trim() === ""}
          className={buttonClass({ variant: "secondary", className: "w-full sm:w-auto" })}
        >
          {t("diveSites.form.fieldGuide.add")}
        </button>
      </div>
      {missed ? (
        <RequestSpecies
          query={query}
          siteId={siteId ?? null}
          onSent={(asked) => {
            setRequested(asked);
            setMissed(false);
            setQuery("");
          }}
        />
      ) : null}
      {requested ? (
        <p className="mt-2 text-sm text-muted">
          {t("diveSites.form.fieldGuide.requestSent", { name: requested })}
        </p>
      ) : null}
      {full ? (
        <p className="mt-2 text-sm text-muted">
          {t("diveSites.form.fieldGuide.full", { max: MAX_SITE_CREATURES })}
        </p>
      ) : null}

      {chosen.length === 0 ? (
        // Nested inside the editor's own box, so no icon — the shared dashed panel is what makes
        // "nothing picked yet" read the same here as it does on a page-level list.
        <EmptyState title={t("diveSites.form.fieldGuide.empty")} icon={false} className="mt-4" />
      ) : (
        <ul className="mt-4 space-y-3">
          {chosen.map((slug, index) => {
            const entry = bySlug.get(slug);
            if (!entry) return null;
            return (
              // The species is the card's title — its photo, kind and name — and Remove sits at the
              // head as on every repeating item; the sentence and the Up/Down pair are the body.
              <FieldGuideCard
                key={slug}
                entry={entry}
                first={index === 0}
                last={index === chosen.length - 1}
                onMove={(delta) => move(index, delta)}
                onRemove={() => setChosen((current) => current.filter((_, at) => at !== index))}
              />
            );
          })}
        </ul>
      )}
    </div>
  );
}

function RequestSpecies({
  query,
  siteId,
  onSent,
}: {
  query: string;
  siteId: string | null;
  onSent: (name: string) => void;
}) {
  const t = useStaffTranslations();
  const [sending, startSending] = useTransition();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <p className="text-sm text-danger">{t("diveSites.form.fieldGuide.notFound")}</p>
      {/* A plain button, never a nested `<form>`: this editor renders
              inside the dive-site form, and a form inside a form is invalid
              HTML that browsers resolve by dropping the inner one. */}
      <button
        type="button"
        disabled={sending}
        onClick={() => {
          const asked = query.trim();
          if (!asked) return;
          startSending(async () => {
            await requestMarineLifeSpecies(asked, siteId);
            onSent(asked);
          });
        }}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        {t("diveSites.form.fieldGuide.requestSpecies")}
      </button>
    </div>
  );
}

function FieldGuideCard({
  entry,
  first,
  last,
  onMove,
  onRemove,
}: {
  entry: FieldGuideCatalogEntry;
  first: boolean;
  last: boolean;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <RepeatingItemCard
      as="li"
      title={
        <div className="flex items-center gap-3">
          <StoredPhoto
            src={entry.imageUrl}
            alt=""
            className="h-16 w-20 shrink-0 rounded-md"
            sizes="80px"
          />
          <div className="min-w-0">
            <p className="text-[0.7rem] font-medium tracking-widest text-primary uppercase">
              {entry.kind}
            </p>
            <p className="font-medium leading-tight">{entry.name}</p>
          </div>
        </div>
      }
      remove={
        <button
          type="button"
          aria-label={t("diveSites.form.fieldGuide.removeAriaLabel", {
            name: entry.name,
          })}
          onClick={onRemove}
          className={repeatingItemRemoveClass}
        >
          {t("diveSites.form.fieldGuide.remove")}
        </button>
      }
    >
      <p className="text-sm leading-relaxed text-muted">{entry.description}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          aria-label={t("diveSites.form.fieldGuide.moveUpAriaLabel", {
            name: entry.name,
          })}
          onClick={() => onMove(-1)}
          disabled={first}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("diveSites.form.fieldGuide.moveUp")}
        </button>
        <button
          type="button"
          aria-label={t("diveSites.form.fieldGuide.moveDownAriaLabel", {
            name: entry.name,
          })}
          onClick={() => onMove(1)}
          disabled={last}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("diveSites.form.fieldGuide.moveDown")}
        </button>
      </div>
    </RepeatingItemCard>
  );
}
