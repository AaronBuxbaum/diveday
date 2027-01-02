import type { ReactNode } from "react";
import { PhoneCopyChip } from "@/app/shop/[shopSlug]/_components/PhoneCopyChip";
import { LiveDeck } from "@/features/boarding/manifest-deck";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { nowDate } from "@/lib/time/clock";
import { livePeople } from "./live-people";
import type { ReadyManifestView } from "./manifest-view";

/** The live page's half of the one Deck: this departure's rows and everything only the server can draw. */
export function DeckRollCall({
  view,
  payload,
  checkpoint,
  attention,
  details,
  status,
  buddiesEnabled,
  exit,
}: {
  view: ReadyManifestView;
  /** The same rows this page hands the phone to keep. */
  payload: OfflineManifestPayload;
  checkpoint: ReactNode;
  attention?: ReactNode;
  status?: ReactNode;
  buddiesEnabled: boolean;
  exit?: ReactNode;
  details: ReactNode;
}) {
  const { manifest, rollCall, actions } = view;
  const { locale, timezone } = rollCall.divers;
  const divers = buddiesEnabled
    ? manifest.divers
    : manifest.divers.map((diver) => ({ ...diver, buddyTeam: undefined }));
  const crew = buddiesEnabled
    ? manifest.crew
    : manifest.crew.map((member) => ({ ...member, buddyTeams: [] }));
  const contexts: Record<string, RollCallCausalContext | undefined> = {};
  for (const diver of manifest.divers) contexts[diver.bookingId] = diver.rollCallContext;
  for (const member of manifest.crew) contexts[member.id] = member.rollCallContext;
  return (
    <LiveDeck
      payload={payload}
      readAt={nowDate().toISOString()}
      checkpoint={view.checkpoint}
      locale={locale}
      live={{
        closed: view.cancelled === "closed",
        people: livePeople({
          divers: { ...rollCall.divers, divers, crew },
          crew: { ...rollCall.crew, divers, crew },
          alerted: view.reader.alerted,
        }),
      }}
      contexts={contexts}
      actions={{ rollCall: actions.rollCall, crewRollCall: actions.crewRollCall }}
      page={{
        checkpoint,
        status,
        exit,
        homeNotice: (
          <p className="mt-2">
            <PhoneCopyChip tripId={manifest.trip.id} locale={locale} timeZone={timezone} />
          </p>
        ),
      }}
      attention={attention}
      details={details}
    />
  );
}
