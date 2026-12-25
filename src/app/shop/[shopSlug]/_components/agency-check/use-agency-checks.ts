"use client";

import { useRouter } from "next/navigation";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from "react";
import type {
  AgencyCheckResult,
  AgencyListedAddResult,
} from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import { callAction } from "@/components/call-action";
import { useMountedRef } from "@/components/use-mounted-ref";
import { focusCardAfterSsi, requestAgencyPage } from "@/components/useCertCheckExtension";
import { type AgencyListedKind, alternateNameSplit } from "@/lib/certifications/agency-check";
import {
  type AgencyCheckableCard,
  type AgencyCheckOutcome,
  runAgencyCheckQueue,
} from "@/lib/certifications/agency-check-queue";
import { agencyListedForm } from "./AgencyListedOffer";
import {
  type AgencyCheckFailure,
  agencyCheckFailure,
  agencyCheckForm,
  agencyCheckMissedName,
  agencyCheckOutcome,
} from "./agency-check-outcome";
import {
  type AgencyCheckCardState,
  type AgencyCheckHostAction,
  type AgencyCheckNames,
  type AgencyCheckQueueState,
  type AgencyListedHostAction,
  agencyCheckCardsToRun,
} from "./agency-check-state";
import { reportFailedCheck } from "./report-failed-check";

type CardStates = Record<string, AgencyCheckCardState>;
type SetCardStates = Dispatch<SetStateAction<CardStates>>;

/** The single check whose toast is up, keyed so a second match lands as a new toast. */
export type AgencyCheckMatchToast = {
  card: AgencyCheckableCard;
  key: number;
  result: Extract<AgencyCheckResult, { verdict: "match" }>;
};

/** One card, end to end: the extension reads the page, the server judges it. */
function useCardCheck({
  action,
  offersListed,
  mounted,
  setStates,
}: {
  action: AgencyCheckHostAction;
  /** The page can file a match's other cards, so the text to post them with is kept. */
  offersListed: boolean;
  mounted: RefObject<boolean>;
  setStates: SetCardStates;
}) {
  /** Every card this page has checked, by id. */
  const [cards, setCards] = useState<Record<string, AgencyCheckableCard>>({});
  const checkCard = useCallback(
    async (
      card: AgencyCheckableCard,
      via: "one" | "all",
      typed?: AgencyCheckNames,
    ): Promise<{ outcome: AgencyCheckOutcome; result: AgencyCheckResult }> => {
      setCards((previous) => ({ ...previous, [card.certificationId]: card }));
      setStates((previous) => ({ ...previous, [card.certificationId]: { phase: "checking" } }));
      const settle = (
        checkResult: AgencyCheckResult,
        failure: AgencyCheckFailure,
        checkedPageText?: string,
      ) => {
        if (!mounted.current) return;
        const offered =
          offersListed &&
          checkResult?.ok === true &&
          checkResult.verdict === "match" &&
          checkResult.offers;
        setStates((previous) => ({
          ...previous,
          [card.certificationId]: {
            phase: "settled",
            result: checkResult,
            failure,
            via,
            ...(offered && checkedPageText ? { pageText: checkedPageText } : {}),
          },
        }));
      };
      // The name the staffer typed, alone; else the record's first and last
      // word, then, for a name of three or more words the page did not find,
      // once more with the rest of it as the family name.
      const spellings = typed ? [typed] : [null, alternateNameSplit(card.fullName)];
      let result: AgencyCheckResult = null;
      let pageText = "";
      for (const [index, names] of spellings.entries()) {
        if (index > 0 && (!names || !agencyCheckMissedName(result))) break;
        const reply = await requestAgencyPage(
          names ? { ...card.query, ...names } : card.query,
          () => focusCardAfterSsi(card.certificationId),
        );
        if (!reply.ok) {
          // Signed out of PADI stops a "Check all" at once, and says why: every PADI card after it
          // would meet the same sign-in.
          reportFailedCheck(card.agency, reply);
          const failure = agencyCheckFailure(reply.reason);
          settle(null, failure);
          return { outcome: agencyCheckOutcome(null, failure) ?? "unreadable", result: null };
        }
        const call = await callAction(() =>
          action(
            card.personId,
            null,
            // A run repaints the page once, at its end (`runAll`).
            agencyCheckForm(card.certificationId, reply.pageText, {
              refreshLater: via === "all",
              cardType: card.cardType,
              ...(names ? { names } : {}),
            }),
          ),
        );
        if (!call.ok) {
          // DiveDay's own server did not answer: the card may or may not have
          // been written, and the staffer is told to reload and see.
          settle(null, "transport");
          return { outcome: "transport", result: null };
        }
        result = call.value;
        pageText = reply.pageText;
      }
      settle(result, null, pageText);
      return { outcome: agencyCheckOutcome(result, null) ?? "refused", result };
    },
    [action, offersListed, mounted, setStates],
  );
  return { cards, checkCard };
}

/** One check's Undo. `onUndone` hears of it once the server has answered. */
function useCheckUndo({
  action,
  mounted,
  setStates,
  onUndone,
}: {
  action: AgencyCheckHostAction;
  mounted: RefObject<boolean>;
  setStates: SetCardStates;
  onUndone: (card: AgencyCheckableCard) => void;
}) {
  return useCallback(
    async (card: AgencyCheckableCard) => {
      const formData = new FormData();
      formData.set("certificationId", card.certificationId);
      if (card.cardType) formData.set("cardType", card.cardType);
      formData.set("intent", "undo");
      const call = await callAction(() => action(card.personId, null, formData));
      const result: AgencyCheckResult = call.ok
        ? call.value
        : { ok: false, reason: "not-undoable" };
      if (!mounted.current) return;
      onUndone(card);
      setStates((previous) => {
        const before = previous[card.certificationId];
        const via = before?.phase === "settled" ? before.via : "one";
        return {
          ...previous,
          [card.certificationId]: { phase: "settled", result, failure: null, via },
        };
      });
    },
    [action, mounted, setStates, onUndone],
  );
}

/** File the ticked cards a match's page listed, with the page text that match kept. */
function useAddListed({
  addListedAction,
  mounted,
  states,
  setStates,
}: {
  addListedAction: AgencyListedHostAction | undefined;
  mounted: RefObject<boolean>;
  states: CardStates;
  setStates: SetCardStates;
}) {
  return useCallback(
    (card: AgencyCheckableCard, kinds: AgencyListedKind[]) => {
      const state = states[card.certificationId];
      const pageText = state?.phase === "settled" ? state.pageText : undefined;
      if (!pageText || !addListedAction) {
        return Promise.resolve<AgencyListedAddResult>({ ok: false });
      }
      const settle = (result: AgencyListedAddResult) => {
        // Filed: the page's text has done its work and is not kept (S5).
        if (result?.ok && mounted.current) {
          setStates((previous) => {
            const current = previous[card.certificationId];
            if (current?.phase !== "settled") return previous;
            const { pageText: _dropped, ...rest } = current;
            return { ...previous, [card.certificationId]: { ...rest, listedAdded: true } };
          });
        }
        return result;
      };
      return addListedAction(
        card.personId,
        null,
        agencyListedForm(card.certificationId, pageText, kinds),
      ).then(settle);
    },
    [addListedAction, states, mounted, setStates],
  );
}

/**
 * **A page's agency checks**: one card at a time, whether pressed on its row or run by "Check all",
 * with each card's outcome kept by id.
 */
export function useAgencyChecks({
  action,
  addListedAction,
  pauseMs,
}: {
  action: AgencyCheckHostAction;
  addListedAction: AgencyListedHostAction | undefined;
  pauseMs: number;
}) {
  const [states, setStates] = useState<CardStates>({});
  const [queue, setQueue] = useState<AgencyCheckQueueState>({ phase: "idle" });
  const [singleBusy, setSingleBusy] = useState(false);
  const [toast, setToast] = useState<AgencyCheckMatchToast | null>(null);
  const router = useRouter();
  const mounted = useMountedRef();
  const inFlight = useRef(false);
  const stopRequested = useRef(false);
  const toasts = useRef(0);
  const { cards, checkCard } = useCardCheck({
    action,
    offersListed: addListedAction !== undefined,
    mounted,
    setStates,
  });
  const clearToast = useCallback((card: AgencyCheckableCard) => {
    setToast((current) =>
      current?.card.certificationId === card.certificationId ? null : current,
    );
  }, []);
  const undo = useCheckUndo({ action, mounted, setStates, onUndone: clearToast });
  const addListed = useAddListed({ addListedAction, mounted, states, setStates });

  const checkOne = useCallback(
    (card: AgencyCheckableCard, typed?: AgencyCheckNames) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setSingleBusy(true);
      void checkCard(card, "one", typed).then(({ result }) => {
        inFlight.current = false;
        if (!mounted.current) return;
        setSingleBusy(false);
        if (result?.ok && result.verdict === "match") {
          toasts.current += 1;
          setToast({ card, key: toasts.current, result });
        }
      });
    },
    [checkCard, mounted],
  );

  const runAll = useCallback(
    (list: readonly AgencyCheckableCard[]) => {
      const toRun = agencyCheckCardsToRun(list, states);
      if (inFlight.current || toRun.length === 0) return;
      inFlight.current = true;
      stopRequested.current = false;
      setToast(null);
      const total = toRun.length;
      setQueue({ phase: "running", done: 0, total });
      void runAgencyCheckQueue({
        cards: toRun,
        check: async (card) => (await checkCard(card, "all")).outcome,
        pauseMs,
        onStart: (_card, done) => {
          if (mounted.current) setQueue({ phase: "running", done: done + 1, total });
        },
        cancelled: () => !mounted.current || stopRequested.current,
      }).then((summary) => {
        inFlight.current = false;
        if (!mounted.current) return;
        setQueue({ phase: "ended", total, ...summary });
        // Each card's post left the repaint to here: once for the whole run,
        // and only when it wrote something.
        if (summary.certified + summary.confirmed > 0) router.refresh();
      });
    },
    [checkCard, pauseMs, states, router, mounted],
  );

  const stopAll = useCallback(() => {
    stopRequested.current = true;
  }, []);

  return {
    cards,
    states,
    queue,
    busy: singleBusy || queue.phase === "running",
    toast,
    checkOne,
    runAll,
    stopAll,
    undo,
    addListed,
  };
}
