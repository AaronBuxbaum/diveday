import { GroupLabel } from "@/components/ui/group-label";
import type { PublicCrewMember } from "@/db/trips/trips";
import { languageNameIn } from "@/i18n/language-labels";
import { diverTranslator } from "@/i18n/messages";
import { cachedListFormat } from "@/lib/time/intl-cache";

/**
 * **The people, not a faceless crew label** (issue #1181, delight report D21).
 *
 * The page has always been able to say *"we speak German"* — an aggregate that
 * names nobody, which is what `ConditionsLine`'s own docblock calls the
 * anonymous claim a shop may make about its staff. This is the other thing a
 * diver wants to know before a boat: who they are actually going out with.
 *
 * **Every name here is that person's own decision.** `tripPublicCrew` filters
 * to `crew_public_consent_at`, which only the person themselves can write
 * (`saveCrewPublicConsentAction`, in Account settings beside their own
 * blackouts). A shop that has switched nothing on renders nothing at all, and
 * so does a departure whose crew have not — which is why this returns null
 * rather than an empty heading.
 *
 * **Role, first name, languages, and nothing else.** No surname, no photo, no
 * biography: D21's boundary is exactly those three facts, and a photo is
 * optional in a feature nobody has asked for and never required by an
 * operational record.
 *
 * **No outer margin.** Its callers place it: `/ready` in the thread's one
 * `space-y-10` run, the pitch's door 24px under the beat above (K-233).
 */
export function TripCrewLine({
  crew,
  locale,
  className = "",
}: {
  crew: readonly PublicCrewMember[];
  locale: string;
  className?: string;
}) {
  if (crew.length === 0) return null;
  const t = diverTranslator(locale);
  return (
    <section className={className || undefined}>
      {/* The door's own label, as its sibling sections open (pixel-craft
          class 12, K-381): a 14px semibold heading here read as a sub-heading
          of the last dive site above it. */}
      <GroupLabel as="h2">{t("trip.crewHeading")}</GroupLabel>
      <ul className="mt-2 flex flex-col gap-1 text-sm text-muted">
        {crew.map((member, index) => {
          const languages = member.languages
            .map((language) => languageNameIn(language, locale) ?? language)
            .filter(Boolean);
          return (
            // Keyed by position, not `member.personId`. React serializes an
            // element as `["$", type, key, props]`, so a key reaches the flight
            // payload embedded in the HTML even though this is a Server
            // Component and the props never cross the boundary — which would
            // put a staff member's internal uuid in view-source on a page
            // anyone can read and Google indexes, as a stable cross-departure
            // correlator for an individual. The list is server-ordered by name
            // and nothing else here needs the id.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <li key={index}>
              {member.away ? (
                // Away on this departure's days (item 12): the role stays,
                // the name and languages go, so nobody is promised.
                t("trip.crewToBeConfirmed", {
                  role: t(`trip.crewRole.${member.tripRole ?? "crew"}`),
                })
              ) : (
                <>
                  <span className="font-medium text-foreground">{member.firstName}</span>
                  {member.tripRole ? ` · ${t(`trip.crewRole.${member.tripRole}`)}` : ""}
                  {/* The languages are the reason a diver reads this line at all,
                  so they are stated even when the roster left the job blank. */}
                  {languages.length > 0
                    ? ` · ${cachedListFormat(locale, { style: "long", type: "conjunction" }).format(languages)}`
                    : ""}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
