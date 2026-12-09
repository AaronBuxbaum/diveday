import { StatusMark } from "@/components/ui/StatusMark";
import {
  type BoardDeparture,
  type BoardStage,
  boardNamesShown,
} from "@/features/boarding/dock-board";
import type { DiverTranslator } from "@/i18n/messages";
import { formatTime } from "@/lib/time/format";

const STAGE_KEY = {
  scheduled: "dockBoard.stageScheduled",
  boarding: "dockBoard.stageBoarding",
  held: "dockBoard.stageHeld",
  out: "dockBoard.stageOut",
  cancelled: "dockBoard.stageCancelled",
} as const satisfies Record<Exclude<BoardStage, "gone">, string>;

/** The stage chip: boarding is the one loud word on the wall, cancelled the one red one. */
function stageClass(stage: Exclude<BoardStage, "gone">): string {
  if (stage === "boarding") return "bg-primary text-primary-foreground";
  if (stage === "held") return "bg-warning-tint text-warning";
  if (stage === "cancelled") return "bg-danger-tint text-danger";
  if (stage === "out") return "bg-primary-tint text-foreground";
  return "border border-border-strong text-foreground";
}

/**
 * One departure as an airport row: the time on a navy tile in safety yellow,
 * the boat and its facts beside it, then everyone aboard by first name and
 * initial with one mark each. Names go once the boat has sailed or is cancelled.
 */
export function BoardDepartureRow({
  departure,
  t,
  locale,
  timeZone,
}: {
  departure: BoardDeparture;
  t: DiverTranslator;
  locale: string;
  timeZone: string;
}) {
  const time = formatTime(departure.startsAt, locale, timeZone);
  const muted = departure.stage === "out" || departure.stage === "cancelled";
  const facts = [
    departure.title,
    departure.captain ? t("dockBoard.captain", { name: departure.captain }) : null,
    departure.meetingPoint ? t("dockBoard.meet", { place: departure.meetingPoint }) : null,
    t("dockBoard.back", { time: formatTime(departure.endsAt, locale, timeZone) }),
  ].filter((fact): fact is string => Boolean(fact));
  return (
    <li
      className={`grid gap-4 border-t-2 border-foreground py-6 first:border-t-0 sm:grid-cols-[auto_1fr] sm:gap-8 lg:py-8 ${
        muted ? "opacity-70" : ""
      }`}
      data-board-departure
    >
      <p
        className={`flex h-fit w-fit items-center rounded-xl bg-primary px-4 py-2 text-5xl leading-none font-bold text-primary-foreground tabular-nums sm:min-w-[4.5ch] sm:justify-center sm:px-5 sm:py-4 sm:text-6xl 2xl:text-7xl ${
          departure.stage === "cancelled" ? "line-through decoration-4" : ""
        }`}
      >
        <span className="sr-only">{t("dockBoard.departs", { time })}</span>
        <span aria-hidden="true">{time}</span>
      </p>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* diveday:allow-type-ramp: a boat's name on a lobby screen, read from the door */}
          <h2 className="text-3xl leading-tight font-bold sm:text-4xl 2xl:text-5xl">
            {departure.boatName ?? departure.title}
          </h2>
          <span
            className={`rounded-full px-3 py-1 text-base font-bold sm:text-lg 2xl:text-xl ${stageClass(departure.stage)}`}
          >
            {t(STAGE_KEY[departure.stage])}
          </span>
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-lg text-muted sm:text-xl 2xl:text-2xl">
          {facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
        {boardNamesShown(departure.stage) ? (
          departure.people.length === 0 ? (
            <p className="mt-5 text-lg text-muted sm:text-xl">{t("dockBoard.nobody")}</p>
          ) : (
            <ul className="mt-5 grid grid-cols-1 gap-x-6 gap-y-2 min-[420px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {departure.people.map((person) => (
                <li
                  key={person.id}
                  className="flex items-baseline justify-between gap-3 border-b border-border py-2 text-xl sm:text-2xl 2xl:text-3xl"
                >
                  <span className="truncate font-bold">{person.name}</span>
                  <span
                    className={`flex shrink-0 items-center gap-1.5 text-base sm:text-lg 2xl:text-xl ${
                      person.mark === "ready" ? "text-success" : "text-warning"
                    }`}
                  >
                    <StatusMark
                      variant={person.mark === "ready" ? "success" : "warning"}
                      size="md"
                    />
                    {person.mark === "ready" ? t("dockBoard.ready") : t("dockBoard.seeDesk")}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    </li>
  );
}
