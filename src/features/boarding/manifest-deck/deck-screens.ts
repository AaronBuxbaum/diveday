export type DeckReceipt = {
  id: string;
  status: string;
  observedAt?: string;
  pending?: boolean;
  eventId?: string;
};

type DeckScreen = "home" | "person" | "receipt" | "find" | "attention";

type DeckScreens = {
  screen: DeckScreen;
  selected: string | null;
  /** The chosen person's own sheet is open under them. */
  exception: boolean;
  receipt: DeckReceipt | null;
  /** The next record waits, so a double tap cannot land on somebody else. */
  held: boolean;
};

type DeckScreenEvent =
  | { type: "show"; screen: "home" | "find" | "attention" }
  | { type: "open"; id: string; exception: boolean }
  | { type: "next"; id: string | undefined; held: boolean }
  | { type: "saved"; id: string; receipt: DeckReceipt | null }
  | { type: "exception"; shown: boolean }
  | { type: "released" };

export const DECK_AT_HOME: DeckScreens = {
  screen: "home",
  selected: null,
  exception: false,
  receipt: null,
  held: false,
};

export function deckScreens(state: DeckScreens, event: DeckScreenEvent): DeckScreens {
  switch (event.type) {
    case "show":
      return { ...state, screen: event.screen };
    case "open":
      return { ...state, screen: "person", selected: event.id, exception: event.exception };
    case "next": {
      const held = state.held || event.held;
      if (event.id === undefined) return { ...state, held, screen: "home" };
      return { ...state, held, screen: "person", selected: event.id, exception: false };
    }
    case "saved":
      return {
        ...state,
        screen: "receipt",
        selected: event.id,
        exception: false,
        receipt: event.receipt,
      };
    case "exception":
      return { ...state, exception: event.shown };
    case "released":
      return { ...state, held: false };
  }
}

/** The next person still to record after `selected`, in list order and around the end. */
export function nextOutstanding(
  people: readonly { id: string; outstanding: boolean }[],
  selected: string | null,
): string | undefined {
  const index = people.findIndex((item) => item.id === selected);
  const ordered = [...people.slice(index + 1), ...people.slice(0, index + 1)];
  return ordered.find((item) => item.outstanding && item.id !== selected)?.id;
}
