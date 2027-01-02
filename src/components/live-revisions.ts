import { fieldOf } from "@/lib/platform/unknown-value";

const SILENCE_MS = 150_000;
const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;

type Ticket = { path: string; protocols: string[]; subscribe: string };

function parsed(text: unknown): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The ticket, `"none"` where no live service is set up, or null when this ask failed. */
async function readTicket(url: string): Promise<Ticket | "none" | null> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 204) return "none";
  if (!response.ok || response.redirected) return null;
  const body: unknown = await response.json();
  const [path, protocols, subscribe] = ["path", "protocols", "subscribe"].map((key) =>
    fieldOf(body, key),
  );
  if (typeof path !== "string" || typeof subscribe !== "string" || !Array.isArray(protocols))
    return null;
  return { path, protocols: protocols.map(String), subscribe };
}

function socketUrl(path: string): string {
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.href;
}

function revisionIn(message: unknown): number | null {
  const event = fieldOf(message, "event");
  const revision = fieldOf(parsed(Array.isArray(event) ? event[0] : event), "revision");
  return typeof revision === "number" ? revision : null;
}

export type LiveListener = {
  readonly listening: boolean;
  retryNow(): void;
  drop(): void;
  stop(): void;
};

/**
 * Hears each new revision the moment it is published. It promises nothing: the caller keeps asking on its own, and
 * calls `drop` when an ask finds a change this never delivered.
 */
export function listenForRevisions(
  ticketUrl: string,
  on: { listening: () => void; revision: (revision: number) => void },
): LiveListener {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let opening = false;
  let listening = false;
  let over = false;

  const isOver = () => over;
  const close = () => {
    clearTimeout(timer);
    listening = false;
    const old = socket;
    socket = null;
    old?.close();
  };
  const retryLater = () => {
    close();
    if (over) return;
    const wait = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** failures);
    failures += 1;
    timer = setTimeout(open, wait * (0.5 + Math.random() / 2));
  };
  const heard = (data: unknown) => {
    clearTimeout(timer);
    timer = setTimeout(retryLater, SILENCE_MS);
    const message = parsed(data);
    const type = fieldOf(message, "type");
    if (type === "subscribe_success") {
      failures = 0;
      listening = true;
      on.listening();
    } else if (type === "data") {
      const revision = revisionIn(message);
      if (revision !== null) on.revision(revision);
    } else if (type === "subscribe_error" || type === "error") {
      retryLater();
    }
  };
  const connect = ({ path, protocols, subscribe }: Ticket) => {
    const next = new WebSocket(socketUrl(path), protocols);
    socket = next;
    timer = setTimeout(retryLater, SILENCE_MS);
    next.onopen = () => next.send(subscribe);
    next.onmessage = ({ data }) => {
      if (socket === next) heard(data);
    };
    next.onclose = () => {
      if (socket === next) retryLater();
    };
  };
  async function open() {
    if (opening || over || socket || !navigator.onLine) return;
    opening = true;
    clearTimeout(timer);
    const ticket = await readTicket(ticketUrl).catch(() => null);
    opening = false;
    if (isOver()) return;
    if (ticket === "none") over = true;
    else if (ticket) connect(ticket);
    else retryLater();
  }
  void open();

  return {
    get listening() {
      return listening;
    },
    retryNow() {
      failures = 0;
      void open();
    },
    drop: retryLater,
    stop() {
      over = true;
      close();
    },
  };
}
