"use client";

import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import { PageBodyHydrated } from "@/components/PageBodyHydrated";
import { PersonAvatar } from "@/components/PersonAvatar";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { controlClass, DateField } from "@/components/ui/form";
import { ITEM_TITLE_CLASS, SHELL_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { useAfterDelay } from "@/components/use-after-delay";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { formatDateTimeTz } from "@/lib/time/format";
import { wallTimeToUtc } from "@/lib/time/zoned";

export type DeckPerson = {
  id: string;
  name: string;
  photoPath?: string | null;
  role: string;
  outstanding: boolean;
  attention?: boolean;
  requiresReview?: boolean;
  status?: string;
  eventId?: string;
  pending?: boolean;
  record: ReactNode;
  undo?: ReactNode;
  details: ReactNode;
};

type DeckMutation = {
  saved: (
    id: string,
    status: string,
    receipt?: { observedAt?: string; pending?: boolean; eventId?: string },
  ) => void;
  setBusy: (busy: boolean) => void;
  observedAt?: string;
  eventId?: string;
  setDeviceNotice: (message: string | null) => void;
  held: boolean;
  briefUndo?: boolean;
};
const DeckMutationContext = createContext<DeckMutation | null>(null);
export const useDeckMutation = () => useContext(DeckMutationContext);

const DeckOpenPersonContext = createContext<((id: string) => void) | null>(null);

/** A name that opens that person with their sheet; outside a deck it is the name alone. */
export function DeckPersonChip({
  id,
  label,
  className,
}: {
  id: string;
  label: string;
  className: string;
}) {
  const open = useContext(DeckOpenPersonContext);
  if (!open) return <span className={className}>{label}</span>;
  return (
    <button type="button" className={className} onClick={() => open(id)}>
      {label}
    </button>
  );
}

function DeckFind({
  people,
  t,
  openPerson,
  navigationClass,
}: {
  people: DeckPerson[];
  t: OfflineManifestTranslator;
  openPerson: (id: string) => void;
  navigationClass: string;
}) {
  const [query, setQuery] = useState("");
  return (
    <div className="py-4">
      <label htmlFor="deck-find" className="sr-only">
        {t("manifest.deck.search")}
      </label>
      <input
        id="deck-find"
        type="search"
        className={controlClass}
        value={query}
        placeholder={t("manifest.deck.search")}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul className="mt-3 divide-y divide-border">
        {people
          .filter((item) => item.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
          .map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-label={
                  people.some((other) => other.id !== item.id && other.name === item.name)
                    ? `${item.name} · ${item.role}`
                    : item.name
                }
                className={`${navigationClass} my-1 justify-start text-start`}
                onClick={() => openPerson(item.id)}
              >
                {item.name}
                <span className="ms-auto text-sm text-muted">{item.role}</span>
              </button>
            </li>
          ))}
      </ul>
      {!people.length ? <p>{t("manifest.deck.empty")}</p> : null}
    </div>
  );
}

function DeckObservation({
  t,
  timeZone,
  busy,
  value,
  onChange,
}: {
  t: OfflineManifestTranslator;
  timeZone: string;
  busy: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label htmlFor="deck-observed-at" className="block text-sm font-semibold">
        {t("manifest.deck.observe")} · {timeZone}
      </label>
      <DateField
        id="deck-observed-at"
        type="datetime-local"
        disabled={busy}
        wrapperClassName="mt-2"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        type="button"
        disabled={busy}
        className={buttonClass({ variant: "link" })}
        onClick={() => onChange("")}
      >
        {t("manifest.deck.now")}
      </button>
    </div>
  );
}

function observationInstant(observation: string, timeZone: string) {
  const parts = observation.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  return parts
    ? wallTimeToUtc(
        {
          year: Number(parts[1]),
          month: Number(parts[2]),
          day: Number(parts[3]),
          hour: Number(parts[4]),
          minute: Number(parts[5]),
        },
        timeZone,
      ).toISOString()
    : undefined;
}

function DeckFooter({
  t,
  busy,
  timeZone,
  observation,
  details,
  detailsRef,
  onFind,
  onObservation,
}: {
  t: OfflineManifestTranslator;
  busy: boolean;
  timeZone: string;
  observation: string;
  details?: ReactNode;
  detailsRef: React.RefObject<HTMLDetailsElement | null>;
  onFind: () => void;
  onObservation: (value: string) => void;
}) {
  return (
    <div data-device-text-deck-pair className="grid grid-cols-2 border-t border-border pt-2">
      <button
        type="button"
        disabled={busy}
        className={buttonClass({ variant: "link", className: "min-h-11" })}
        onClick={onFind}
      >
        {t("manifest.deck.find")}
      </button>
      <details ref={detailsRef} className="group/more contents [&::details-content]:col-span-2">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-center gap-2 font-semibold [&::-webkit-details-marker]:hidden">
          {t("manifest.deck.details")}
          <DisclosureCaret direction="down" className="size-4 group-open/more:rotate-180" />
        </summary>
        <div className="col-span-2 mt-4 space-y-6">
          <DeckObservation
            {...{ t, timeZone, busy }}
            value={observation}
            onChange={onObservation}
          />
          {details}
        </div>
      </details>
    </div>
  );
}

/** Navigation never invokes a recording action. Receipts are an explicit saved outcome. */
function DeckPersonHeading({ person, receipt }: { person: DeckPerson; receipt: boolean }) {
  return (
    <div className="flex items-center gap-4">
      {person.photoPath ? (
        <PersonAvatar
          name={person.name}
          photoPath={person.photoPath}
          size="lg"
          // The face is for knowing who to record. Once the receipt names
          // what was recorded, a short phone gives its room to Next person.
          // mutation-ok: a media-query class only; jsdom has no viewport height
          className={receipt ? "[@media(max-height:640px)]:hidden" : ""}
        />
      ) : null}
      <div className="min-w-0">
        <p className="text-sm text-muted">{person.role}</p>
        <h2 className={`mt-1 ${SHELL_TITLE_CLASS} wrap-anywhere`}>{person.name}</h2>
      </div>
    </div>
  );
}

export const RECEIPT_MS = 1200;
export const DOUBLE_TAP_GUARD_MS = 600;

type DeckReceipt = {
  id: string;
  status: string;
  observedAt?: string;
  pending?: boolean;
  eventId?: string;
};

function receiptWords(t: OfflineManifestTranslator, receipt: DeckReceipt, isDeparture: boolean) {
  if (receipt.status === "boarded") return t("manifest.deck.savedAboard");
  return isDeparture ? t("manifest.deck.savedAshore") : t("manifest.deck.savedMissing");
}

function deliveryWords(t: OfflineManifestTranslator, receipt: DeckReceipt, person: DeckPerson) {
  const pending =
    receipt.eventId && receipt.eventId === person.eventId ? person.pending : receipt.pending;
  return pending ? t("manifest.deck.pendingReceipt") : t("manifest.deck.sentReceipt");
}

function DeckLastReceipt({
  person,
  receipt,
  t,
  isDeparture,
}: {
  person: DeckPerson;
  receipt: DeckReceipt;
  t: OfflineManifestTranslator;
  isDeparture: boolean;
}) {
  const deck = useDeckMutation();
  return (
    <div
      data-deck-receipt={person.id}
      className="mt-2 flex items-center justify-between gap-3 border-b border-border text-sm"
    >
      <p className="min-w-0 wrap-anywhere">
        <span className="font-semibold">{person.name}</span>
        {" · "}
        {receiptWords(t, receipt, isDeparture)}
        {" · "}
        {deliveryWords(t, receipt, person)}
      </p>
      {deck ? (
        <DeckMutationContext.Provider
          value={{ ...deck, eventId: receipt.eventId, briefUndo: true }}
        >
          {person.undo}
        </DeckMutationContext.Provider>
      ) : null}
    </div>
  );
}

function DeckHome({
  t,
  complete,
  hasAttention,
  empty,
  onAttention,
  onStart,
}: {
  t: OfflineManifestTranslator;
  complete: boolean;
  hasAttention: boolean;
  empty: boolean;
  onAttention: () => void;
  onStart: () => void;
}) {
  const primaryClass = buttonClass({ size: "deck", className: "w-full" });
  return (
    <div className="flex min-h-52 flex-col justify-center gap-4 py-6">
      {complete && !hasAttention ? (
        <p className={SUB_TITLE_CLASS} role="status">
          {t("manifest.deck.complete")}
        </p>
      ) : null}
      {hasAttention ? (
        <button type="button" className={primaryClass} onClick={onAttention}>
          {t("manifest.deck.review")}
        </button>
      ) : null}
      <button
        type="button"
        // mutation-ok: which of two button styles; the Review button above takes the lead
        className={
          hasAttention
            ? buttonClass({ variant: "secondary", size: "boat", className: "w-full" })
            : primaryClass
        }
        disabled={empty}
        onClick={onStart}
      >
        {t("manifest.deck.start")}
      </button>
    </div>
  );
}

export function DeckFlow({
  people,
  t,
  checkpoint,
  progress,
  complete,
  attention,
  details,
  delivery,
  homeNotice,
  timeZone,
  status,
  exit,
  isDeparture = false,
  locale,
  refusedTaps,
}: {
  people: DeckPerson[];
  t: OfflineManifestTranslator;
  checkpoint: ReactNode;
  progress: string;
  complete: boolean;
  attention?: ReactNode;
  details?: ReactNode;
  delivery?: ReactNode;
  homeNotice?: ReactNode;
  timeZone: string;
  status?: ReactNode;
  exit?: ReactNode;
  isDeparture?: boolean;
  locale: string;
  refusedTaps?: ReadonlySet<string>;
}) {
  const [openScreen, setScreen] = useState<"home" | "person" | "receipt" | "find" | "attention">(
    "home",
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exception, setException] = useState(false);
  const [observation, setObservation] = useState("");
  const [lastReceipt, setReceipt] = useState<DeckReceipt | null>(null);
  const receipt =
    lastReceipt?.eventId && refusedTaps?.has(lastReceipt.eventId) ? null : lastReceipt;
  const screen = openScreen === "receipt" && !receipt ? "person" : openScreen;
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [held, setHeld] = useState(false);
  useAfterDelay(held, DOUBLE_TAP_GUARD_MS, () => setHeld(false));
  const observedAt = observationInstant(observation, timeZone);
  const person = people.find((item) => item.id === selected);
  const hasAttention = Boolean(attention) || people.some((item) => item.attention);
  const openPerson = (id: string) => {
    setSelected(id);
    setException(false);
    setScreen("person");
  };
  const next = () => {
    const index = people.findIndex((item) => item.id === selected);
    const ordered = [...people.slice(index + 1), ...people.slice(0, index + 1)];
    const candidate = ordered.find((item) => item.outstanding && item.id !== selected);
    if (candidate) openPerson(candidate.id);
    else setScreen("home");
  };
  const goOn = () => {
    setHeld(true);
    next();
  };
  const last = receipt ? people.find((item) => item.id === receipt.id) : undefined;
  const lastStands =
    last && (screen === "home" || (screen === "person" && selected !== last.id)) ? last : null;
  useAfterDelay(
    screen === "receipt" && receipt?.status === "boarded" && !person?.requiresReview && !busy,
    RECEIPT_MS,
    () => {
      const reading = document.activeElement?.closest("[data-deck-receipt]");
      if (!reading && !detailsRef.current?.open) goOn();
    },
  );
  const navigationClass = buttonClass({ variant: "secondary", size: "boat", className: "w-full" });
  const primaryClass = buttonClass({ size: "deck", className: "w-full" });
  return (
    <DeckMutationContext.Provider
      value={{
        saved: (id, status, evidence) => {
          if (!people.some((item) => item.id === id)) return;
          setSelected(id);
          setReceipt(status === "cleared" ? null : { id, status, ...evidence });
          setException(false);
          setScreen(status === "cleared" ? "person" : "receipt");
        },
        setBusy,
        observedAt,
        eventId: receipt?.id === selected ? receipt.eventId : undefined,
        setDeviceNotice,
        held,
      }}
    >
      <DeckOpenPersonContext.Provider
        value={(id) => {
          if (!people.some((item) => item.id === id)) return;
          openPerson(id);
          setException(true);
        }}
      >
        <section
          id="deck-flow"
          data-device-text-deck
          data-deck-screen={screen}
          className="mx-auto w-full max-w-xl"
          aria-label={t("manifest.deck.title")}
        >
          <div data-device-text-deck-header className="flex items-center justify-between gap-3">
            <h1 className={ITEM_TITLE_CLASS} aria-label={t("manifest.deck.title")}>
              <button
                type="button"
                disabled={busy}
                aria-label={t("manifest.deck.home")}
                className={buttonClass({ variant: "link", flush: "padded" })}
                onClick={() => setScreen("home")}
              >
                {t("manifest.deck.title")}
              </button>
            </h1>
            {exit}
          </div>
          <div data-device-text-deck-checkpoint className="mt-1">
            {checkpoint}
          </div>
          <p className="mt-1 text-base font-semibold tabular-nums">{progress}</p>
          {status}
          {deviceNotice ? (
            <button
              type="button"
              data-deck-device-status
              className={buttonClass({ variant: "danger", className: "mt-2 w-full text-start" })}
              onClick={() => {
                // mutation-ok: the footer's details is always drawn, so the ref is always set
                if (detailsRef.current) detailsRef.current.open = true;
              }}
            >
              {deviceNotice}
            </button>
          ) : null}
          {observation ? (
            <p className="mt-1 text-sm font-semibold text-warning-strong">
              {t("manifest.deck.observe")}: {observation.replace("T", " ")} · {timeZone}
            </p>
          ) : null}
          {delivery ? (
            <div className="mt-1 text-base" role="status">
              {delivery}
            </div>
          ) : null}
          {screen === "home" ? homeNotice : null}
          {receipt && lastStands ? (
            <DeckLastReceipt person={lastStands} {...{ receipt, t, isDeparture }} />
          ) : null}
          {hasAttention && screen !== "attention" ? (
            <button
              type="button"
              disabled={busy}
              className={buttonClass({ variant: "danger", className: "mt-3 w-full" })}
              onClick={() => setScreen("attention")}
            >
              {t("manifest.deck.attention")}
            </button>
          ) : null}
          {screen === "home" ? (
            <DeckHome
              {...{ t, complete, hasAttention }}
              empty={!people.length}
              onAttention={() => setScreen("attention")}
              onStart={() => {
                const first = people.find((item) => item.outstanding) || people[0];
                // mutation-ok: the button is disabled with nobody on the list, so first is set
                if (first) openPerson(first.id);
              }}
            />
          ) : null}
          {(screen === "person" || screen === "receipt") && person ? (
            <div
              className="py-2"
              key={person.id}
              data-deck-receipt={screen === "receipt" ? person.id : undefined}
            >
              <DeckPersonHeading
                person={person}
                // mutation-ok: the receipt flag only hides the face on a short viewport
                receipt={screen === "receipt"}
              />
              {screen === "receipt" ? (
                <>
                  <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
                    <p className={ITEM_TITLE_CLASS} role="status">
                      {receipt ? receiptWords(t, receipt, isDeparture) : null}
                    </p>
                    {receipt?.id === person.id ? (
                      <p className="text-base">{deliveryWords(t, receipt, person)}</p>
                    ) : null}
                  </div>
                  {receipt?.id === person.id && receipt.observedAt ? (
                    <p className="mt-1 text-sm">
                      {t("manifest.deck.observedLabel")}:{" "}
                      <time dateTime={receipt.observedAt}>
                        {formatDateTimeTz(new Date(receipt.observedAt), locale, timeZone)}
                      </time>
                    </p>
                  ) : null}
                  {person.requiresReview ? (
                    <button
                      type="button"
                      className={`${navigationClass} mt-4`}
                      onClick={() => setException(true)}
                    >
                      {t("manifest.deck.review")}
                    </button>
                  ) : (
                    <div className="mt-2">{person.undo}</div>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    className={`${primaryClass} mt-2`}
                    onClick={goOn}
                  >
                    {t("manifest.deck.next")}
                  </button>
                </>
              ) : (
                <>
                  {person.status ? (
                    <p className="mt-2 text-sm font-semibold">{person.status}</p>
                  ) : null}
                  <div className="mt-5 [@media(max-height:640px)]:mt-2">{person.record}</div>
                  <div data-device-text-deck-pair className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      className={buttonClass({ variant: "link", flush: true, className: "w-full" })}
                      onClick={() => setException((value) => !value)}
                    >
                      {t("manifest.deck.exception")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={buttonClass({ variant: "link", flush: true, className: "w-full" })}
                      onClick={next}
                    >
                      {t("manifest.deck.later")}
                    </button>
                  </div>
                </>
              )}
              {exception ? <div className="mt-5">{person.details}</div> : null}
            </div>
          ) : null}
          {screen === "find" ? <DeckFind {...{ people, t, openPerson, navigationClass }} /> : null}
          {screen === "attention" ? (
            <div className="space-y-4 py-4">
              {attention}
              {people
                .filter((item) => item.attention)
                .map((item) => (
                  <div key={item.id}>
                    <button
                      type="button"
                      className={navigationClass}
                      onClick={() => {
                        openPerson(item.id);
                        setException(true);
                      }}
                    >
                      {item.name}
                    </button>
                  </div>
                ))}
            </div>
          ) : null}
          <DeckFooter
            {...{ t, busy, timeZone, observation, details }}
            detailsRef={detailsRef}
            onFind={() => setScreen("find")}
            onObservation={setObservation}
          />
          <PageBodyHydrated />
        </section>
      </DeckOpenPersonContext.Provider>
    </DeckMutationContext.Provider>
  );
}
