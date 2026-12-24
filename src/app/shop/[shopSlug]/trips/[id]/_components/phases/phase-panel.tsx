import type { ReactNode } from "react";
import type { TripGuests } from "@/features/trips/trip-guests";
import type { ClockPhase } from "@/lib/trips/trip-clock";
import type { TripSentence } from "../trip-sentence";
import { BuddyTeamsCard } from "./BuddyTeamsCard";
import { CheckInPhase } from "./CheckInPhase";
import { FillingPhase } from "./FillingPhase";
import { ReadyPhase } from "./ReadyPhase";
import { type PhaseRecordContext, WaterPhase } from "./WaterPhase";
import { WrappedPhase } from "./WrappedPhase";

export function phasePanel({
  shown,
  guests,
  roster,
  quiet,
  deskOpen,
  buddies,
  rollCallHero,
  record,
  sentence,
  cancelled,
}: {
  shown: ClockPhase;
  guests: ReactNode;
  roster: TripGuests;
  quiet: ReactNode;
  deskOpen: boolean;
  buddies: { open: boolean; error: string | undefined };
  rollCallHero: boolean;
  record: PhaseRecordContext;
  sentence: TripSentence;
  cancelled: boolean;
}) {
  const teams = (surface: "ready" | "checkin") => (
    <BuddyTeamsCard {...record} surface={surface} open={buddies.open} buddyError={buddies.error} />
  );
  switch (shown) {
    case "filling":
      return <FillingPhase guests={guests} />;
    case "ready":
      return (
        <ReadyPhase
          record={record}
          guests={guests}
          deskOpen={deskOpen}
          prep={quiet}
          buddies={teams("ready")}
        />
      );
    case "checkin":
      return (
        <CheckInPhase record={record} guests={guests} quiet={quiet} buddies={teams("checkin")} />
      );
    case "water":
      return (
        <WaterPhase
          record={record}
          guests={guests}
          sentence={sentence}
          cancelled={cancelled}
          door={rollCallHero}
        />
      );
    case "wrapped":
      return (
        <WrappedPhase
          record={record}
          guests={guests}
          roster={roster}
          sentence={sentence}
          cancelled={cancelled}
        />
      );
  }
}
