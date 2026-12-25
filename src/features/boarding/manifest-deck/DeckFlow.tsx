"use client";

import { createContext, type ReactNode, useContext, useReducer, useRef, useState } from "react";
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
import { DECK_AT_HOME, type DeckReceipt, deckScreens, nextOutstanding } from "./deck-screens";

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

const PRIMARY_CLASS = buttonClass({ size: "deck", className: "w-full" });
const NAVIGATION_CLASS = buttonClass({ variant: "secondary", size: "boat", className: "w-full" });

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
}: {
  people: DeckPerson[];
  t: OfflineManifestTranslator;
  openPerson: (id: string) => void;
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
                className={`${NAVIGATION_CLASS} my-1 justify-start text-start`}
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
          // Once the receipt says who, a short phone gives the face's room to Next person.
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
const DOUBLE_TAP_GUARD_MS = 600;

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
      <DeckMutationContext.Provider
        value={deck && { ...deck, eventId: receipt.eventId, briefUndo: true }}
      >
        {person.undo}
      </DeckMutationContext.Provider>
    </div>
  );
}

function DeckHome({
  t,
  complete,
  hasAttention,
  onAttention,
  onStart,
}: {
  t: OfflineManifestTranslator;
  complete: boolean;
  hasAttention: boolean;
  onAttention: () => void;
  onStart: (() => void) | undefined;
}) {
  return (
    <div className="flex min-h-52 flex-col justify-center gap-4 py-6">
      {complete && !hasAttention ? (
        <p className={SUB_TITLE_CLASS} role="status">
          {t("manifest.deck.complete")}
        </p>
      ) : null}
      {hasAttention ? (
        <button type="button" className={PRIMARY_CLASS} onClick={onAttention}>
          {t("manifest.deck.review")}
        </button>
      ) : null}
      <button
        type="button"
        className={
          hasAttention
            ? buttonClass({ variant: "secondary", size: "boat", className: "w-full" })
            : PRIMARY_CLASS
        }
        disabled={!onStart}
        onClick={onStart}
      >
        {t("manifest.deck.start")}
      </button>
    </div>
  );
}

function DeckHeader({
  t,
  busy,
  exit,
  checkpoint,
  progress,
  status,
  deviceNotice,
  observation,
  timeZone,
  delivery,
  onHome,
  onDeviceNotice,
}: {
  t: OfflineManifestTranslator;
  busy: boolean;
  exit?: ReactNode;
  checkpoint: ReactNode;
  progress: string;
  status?: ReactNode;
  deviceNotice: string | null;
  observation: string;
  timeZone: string;
  delivery?: ReactNode;
  onHome: () => void;
  onDeviceNotice: () => void;
}) {
  return (
    <>
      <div data-device-text-deck-header className="flex items-center justify-between gap-3">
        <h1 className={ITEM_TITLE_CLASS} aria-label={t("manifest.deck.title")}>
          <button
            type="button"
            disabled={busy}
            aria-label={t("manifest.deck.home")}
            className={buttonClass({ variant: "link", flush: "padded" })}
            onClick={onHome}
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
          onClick={onDeviceNotice}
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
    </>
  );
}

function DeckReceiptPanel({
  person,
  receipt,
  t,
  busy,
  isDeparture,
  locale,
  timeZone,
  onReview,
  onNext,
}: {
  person: DeckPerson;
  receipt: DeckReceipt;
  t: OfflineManifestTranslator;
  busy: boolean;
  isDeparture: boolean;
  locale: string;
  timeZone: string;
  onReview: () => void;
  onNext: () => void;
}) {
  return (
    <>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-3">
        <p className={ITEM_TITLE_CLASS} role="status">
          {receiptWords(t, receipt, isDeparture)}
        </p>
        <p className="text-base">{deliveryWords(t, receipt, person)}</p>
      </div>
      {receipt.observedAt ? (
        <p className="mt-1 text-sm">
          {t("manifest.deck.observedLabel")}:{" "}
          <time dateTime={receipt.observedAt}>
            {formatDateTimeTz(new Date(receipt.observedAt), locale, timeZone)}
          </time>
        </p>
      ) : null}
      {person.requiresReview ? (
        <button type="button" className={`${NAVIGATION_CLASS} mt-4`} onClick={onReview}>
          {t("manifest.deck.review")}
        </button>
      ) : (
        <div className="mt-2">{person.undo}</div>
      )}
      <button type="button" disabled={busy} className={`${PRIMARY_CLASS} mt-2`} onClick={onNext}>
        {t("manifest.deck.next")}
      </button>
    </>
  );
}

function DeckRecordPanel({
  person,
  t,
  busy,
  onException,
  onLater,
}: {
  person: DeckPerson;
  t: OfflineManifestTranslator;
  busy: boolean;
  onException: () => void;
  onLater: () => void;
}) {
  return (
    <>
      {person.status ? <p className="mt-2 text-sm font-semibold">{person.status}</p> : null}
      <div className="mt-5 [@media(max-height:640px)]:mt-2">{person.record}</div>
      <div data-device-text-deck-pair className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={busy}
          className={buttonClass({ variant: "link", flush: true, className: "w-full" })}
          onClick={onException}
        >
          {t("manifest.deck.exception")}
        </button>
        <button
          type="button"
          disabled={busy}
          className={buttonClass({ variant: "link", flush: true, className: "w-full" })}
          onClick={onLater}
        >
          {t("manifest.deck.later")}
        </button>
      </div>
    </>
  );
}

function DeckAttention({
  attention,
  people,
  onOpen,
}: {
  attention?: ReactNode;
  people: DeckPerson[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="space-y-4 py-4">
      {attention}
      {people
        .filter((item) => item.attention)
        .map((item) => (
          <div key={item.id}>
            <button type="button" className={NAVIGATION_CLASS} onClick={() => onOpen(item.id)}>
              {item.name}
            </button>
          </div>
        ))}
    </div>
  );
}

function DeckOpenPerson({
  person,
  receipt,
  exception,
  next,
  onSheet,
  ...words
}: {
  person: DeckPerson;
  receipt: DeckReceipt | null;
  t: OfflineManifestTranslator;
  busy: boolean;
  isDeparture: boolean;
  locale: string;
  timeZone: string;
  exception: boolean;
  next: (hold: boolean) => void;
  onSheet: (shown: boolean) => void;
}) {
  return (
    <div className="py-2" data-deck-receipt={receipt ? person.id : undefined}>
      <DeckPersonHeading person={person} receipt={receipt !== null} />
      {receipt ? (
        <DeckReceiptPanel
          {...{ person, receipt }}
          {...words}
          onReview={() => onSheet(true)}
          onNext={() => next(true)}
        />
      ) : (
        <DeckRecordPanel
          person={person}
          t={words.t}
          busy={words.busy}
          onException={() => onSheet(!exception)}
          onLater={() => next(false)}
        />
      )}
      {exception ? <div className="mt-5">{person.details}</div> : null}
    </div>
  );
}

function useDeckScreens({
  people,
  refusedTaps,
  busy,
  detailsRef,
}: {
  people: DeckPerson[];
  refusedTaps?: ReadonlySet<string>;
  busy: boolean;
  detailsRef: React.RefObject<HTMLDetailsElement | null>;
}) {
  const [open, dispatch] = useReducer(deckScreens, DECK_AT_HOME);
  const { selected, exception, held } = open;
  const receipt =
    open.receipt?.eventId && refusedTaps?.has(open.receipt.eventId) ? null : open.receipt;
  const screen = open.screen === "receipt" && !receipt ? "person" : open.screen;
  const person = people.find((item) => item.id === selected);
  const next = (hold: boolean) =>
    dispatch({ type: "next", id: nextOutstanding(people, selected), held: hold });
  useAfterDelay(held, DOUBLE_TAP_GUARD_MS, () => dispatch({ type: "released" }));
  useAfterDelay(
    screen === "receipt" && receipt?.status === "boarded" && !person?.requiresReview && !busy,
    RECEIPT_MS,
    () => {
      const reading = document.activeElement?.closest("[data-deck-receipt]");
      if (!reading && !detailsRef.current?.open) next(true);
    },
  );
  return { screen, selected, person, exception, receipt, held, dispatch, next };
}

function DeckScreen({
  people,
  t,
  complete,
  attention,
  hasAttention,
  screens: { screen, person, receipt, exception, dispatch, next },
  ...reading
}: {
  people: DeckPerson[];
  t: OfflineManifestTranslator;
  complete: boolean;
  attention?: ReactNode;
  hasAttention: boolean;
  busy: boolean;
  isDeparture: boolean;
  locale: string;
  timeZone: string;
  screens: ReturnType<typeof useDeckScreens>;
}) {
  const openPerson = (id: string) => dispatch({ type: "open", id, exception: false });
  const openSheet = (id: string) => dispatch({ type: "open", id, exception: true });
  const first = people.find((item) => item.outstanding) || people.at(0);
  return (
    <>
      {screen === "home" ? (
        <DeckHome
          {...{ t, complete, hasAttention }}
          onAttention={() => dispatch({ type: "show", screen: "attention" })}
          onStart={first && (() => openPerson(first.id))}
        />
      ) : null}
      {(screen === "person" || screen === "receipt") && person ? (
        <DeckOpenPerson
          key={person.id}
          receipt={screen === "receipt" ? receipt : null}
          {...{ person, t, exception, next }}
          {...reading}
          onSheet={(shown) => dispatch({ type: "exception", shown })}
        />
      ) : null}
      {screen === "find" ? <DeckFind {...{ people, t, openPerson }} /> : null}
      {screen === "attention" ? (
        <DeckAttention {...{ attention, people }} onOpen={openSheet} />
      ) : null}
    </>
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
  const [busy, setBusy] = useState(false);
  const [observation, setObservation] = useState("");
  const [deviceNotice, setDeviceNotice] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const screens = useDeckScreens({
    people,
    refusedTaps,
    busy,
    detailsRef,
  });
  const { screen, selected, receipt, held, dispatch } = screens;
  const observedAt = observationInstant(observation, timeZone);
  const hasAttention = Boolean(attention) || people.some((item) => item.attention);
  const last = receipt ? people.find((item) => item.id === receipt.id) : undefined;
  const lastStands =
    last && (screen === "home" || (screen === "person" && selected !== last.id)) ? last : null;
  return (
    <DeckMutationContext.Provider
      value={{
        saved: (id, nextStatus, evidence) => {
          if (!people.some((item) => item.id === id)) return;
          dispatch({
            type: "saved",
            id,
            receipt: nextStatus === "cleared" ? null : { id, status: nextStatus, ...evidence },
          });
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
          if (people.some((item) => item.id === id))
            dispatch({ type: "open", id, exception: true });
        }}
      >
        <section
          id="deck-flow"
          data-device-text-deck
          data-deck-screen={screen}
          className="mx-auto w-full max-w-xl"
          aria-label={t("manifest.deck.title")}
        >
          <DeckHeader
            {...{ t, busy, exit, checkpoint, progress, status, deviceNotice, observation }}
            {...{ timeZone, delivery }}
            onHome={() => dispatch({ type: "show", screen: "home" })}
            onDeviceNotice={() => detailsRef.current?.toggleAttribute("open", true)}
          />
          {screen === "home" ? homeNotice : null}
          {receipt && lastStands ? (
            <DeckLastReceipt person={lastStands} {...{ receipt, t, isDeparture }} />
          ) : null}
          {hasAttention && screen !== "attention" ? (
            <button
              type="button"
              disabled={busy}
              className={buttonClass({ variant: "danger", className: "mt-3 w-full" })}
              onClick={() => dispatch({ type: "show", screen: "attention" })}
            >
              {t("manifest.deck.attention")}
            </button>
          ) : null}
          <DeckScreen
            {...{
              people,
              t,
              complete,
              attention,
              hasAttention,
              busy,
              isDeparture,
              locale,
              timeZone,
            }}
            screens={screens}
          />
          <DeckFooter
            {...{ t, busy, timeZone, observation, details }}
            detailsRef={detailsRef}
            onFind={() => dispatch({ type: "show", screen: "find" })}
            onObservation={setObservation}
          />
          <PageBodyHydrated />
        </section>
      </DeckOpenPersonContext.Provider>
    </DeckMutationContext.Provider>
  );
}
