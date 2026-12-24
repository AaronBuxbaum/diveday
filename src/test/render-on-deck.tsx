import {
  diverContext,
  ENGLISH,
  type TestLocale,
  TRANSLATORS,
} from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/diver-roll-call.test-support";
import type { DiverRollCallContext } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/diver-roll-call-context";
import { livePeople } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/live-people";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { renderStaff } from "@/test/staff-intl";

/** What the live Deck's sheet shows about each diver: the flags under the name, then the facts. */
export function renderOnDeck({
  divers,
  checkpoint = "after_dive_1",
  locale = ENGLISH,
  crew = [],
  ...context
}: Partial<DiverRollCallContext> & { divers: TripManifest["divers"]; locale?: TestLocale }) {
  const shared = {
    ...diverContext(context),
    divers,
    crew,
    checkpoint,
    isDeparture: checkpoint === "departure",
    locale,
    t: TRANSLATORS[locale],
  };
  const people = livePeople({
    divers: shared,
    crew: { ...shared, buddyTeamLabel: () => null },
    alerted: new Set(),
  });
  return renderStaff(
    <ul>
      {[...divers.map((item) => item.bookingId), ...crew.map((item) => item.id)].map((id) => (
        <li key={id} data-person={id}>
          <div data-deck-flags="">{people[id]?.flags}</div>
          {people[id]?.facts}
          {people[id]?.missing}
        </li>
      ))}
    </ul>,
    locale,
  );
}
