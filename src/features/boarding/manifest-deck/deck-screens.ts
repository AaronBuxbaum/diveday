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
  exception: boolean;
  receipt: DeckReceipt | null;
  /** A record just brought on screen waits, so a double tap cannot land on somebody else. */
  hold: number;
  released: number;
};

type DeckScreenEvent =
  | { type: "show"; screen: "home" | "find" | "attention" }
  | { type: "open"; id: string; exception: boolean }
  | { type: "next"; id: string | undefined }
  | { type: "saved"; id: string; receipt: DeckReceipt | null }
  | { type: "exception"; shown: boolean }
  | { type: "released"; hold: number };

export const DECK_AT_HOME: DeckScreens = {
  screen: "home",
  selected: null,
  exception: false,
  receipt: null,
  hold: 0,
  released: 0,
};

export function deckScreens(state: DeckScreens, event: DeckScreenEvent): DeckScreens {
  switch (event.type) {
    case "show":
      return { ...state, screen: event.screen };
    case "open":
      return {
        ...state,
        hold: state.hold + 1,
        screen: "person",
        selected: event.id,
        exception: event.exception,
      };
    case "next": {
      const hold = state.hold + 1;
      if (event.id === undefined) return { ...state, hold, screen: "home" };
      return { ...state, hold, screen: "person", selected: event.id, exception: false };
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
      return { ...state, released: event.hold };
  }
}

export function nextOutstanding(
  people: readonly { id: string; outstanding: boolean }[],
  selected: string | null,
): string | undefined {
  const index = people.findIndex((item) => item.id === selected);
  const ordered = [...people.slice(index + 1), ...people.slice(0, index + 1)];
  return ordered.find((item) => item.outstanding && item.id !== selected)?.id;
}
