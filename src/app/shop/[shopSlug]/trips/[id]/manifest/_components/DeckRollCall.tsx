import type { ReactNode } from "react";
import { LiveDeck } from "@/features/boarding/manifest-deck";
import { OnThisPhoneChip } from "@/features/boarding/on-this-phone-chip";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { nowDate } from "@/lib/time/clock";
import { livePeople } from "./live-people";
import type { readManifestView } from "./manifest-view";
import { rollCallRefusals } from "./roll-call-copy";

type ManifestView = Extract<Awaited<ReturnType<typeof readManifestView>>, { status: "ready" }>;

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
  view: ManifestView;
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
  const { t, shopSlug, tripId, locale, timezone } = rollCall.divers;
  const divers = buddiesEnabled
    ? manifest.divers
    : manifest.divers.map((diver) => ({ ...diver, buddyTeam: undefined }));
  const crew = buddiesEnabled
    ? manifest.crew
    : manifest.crew.map((member) => ({ ...member, buddyTeams: [] }));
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
      contexts={Object.fromEntries([
        ...manifest.divers.map((diver) => [diver.bookingId, diver.rollCallContext]),
        ...manifest.crew.map((member) => [member.id, member.rollCallContext]),
      ])}
      actions={{ rollCall: actions.rollCall, crewRollCall: actions.crewRollCall }}
      refusals={rollCallRefusals(
        t,
        shopSlug,
        tripId,
        manifest.divers.map((diver) => diver.bookingId),
      )}
      page={{
        checkpoint,
        status,
        exit,
        homeNotice: (
          <p className="mt-2">
            <OnThisPhoneChip
              tripId={manifest.trip.id}
              locale={locale}
              timeZone={timezone}
              words={{
                saved: t.raw("shared.offlineManifest.onThisPhone.saved"),
                stale: t.raw("shared.offlineManifest.onThisPhone.stale"),
                expired: t.raw("shared.offlineManifest.onThisPhone.expired"),
                notSaved: t("shared.offlineManifest.onThisPhone.notSaved"),
              }}
            />
          </p>
        ),
      }}
      attention={attention}
      details={details}
    />
  );
}
