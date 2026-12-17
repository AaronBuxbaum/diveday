import type * as SentrySdk from "@sentry/nextjs";

/**
 * The browser's Sentry, loaded when idle (ADR 20260727-sentry-error-monitoring-q7fk2p), off the first-load floor. Until then two listeners remember errors and hand them over marked unhandled; a root-boundary report loads it at once.
 * A failed load lets the page go: a broken reporter must never break a page.
 */
export type SentryBrowserSdk = Pick<
  typeof SentrySdk,
  "init" | "captureException" | "captureRouterTransitionStart"
>;

type Listener = (event: unknown) => void;

/** Bounded, for a page throwing in a loop. */
const EARLY_ERROR_LIMIT = 20;

export function deferSentry<Sdk extends SentryBrowserSdk>(options: {
  load: () => Promise<Sdk>;
  init: (sdk: Sdk) => void;
  target: {
    addEventListener: (type: string, listener: Listener) => void;
    removeEventListener: (type: string, listener: Listener) => void;
  };
  whenIdle: (run: () => void) => void;
}): {
  captureException: (error: unknown) => void;
  onRouterTransitionStart: (href: string, navigationType: string) => void;
} {
  const early: Array<{ error: unknown; type?: "onerror" | "onunhandledrejection" }> = [];
  const remember = (error: unknown, type: "onerror" | "onunhandledrejection") => {
    if (early.length < EARLY_ERROR_LIMIT) early.push({ error, type });
  };
  const onError: Listener = (event) => {
    const { error, message } = event as { error?: unknown; message?: unknown };
    remember(error ?? message, "onerror");
  };
  const onRejection: Listener = (event) => {
    remember((event as { reason?: unknown }).reason, "onunhandledrejection");
  };
  options.target.addEventListener("error", onError);
  options.target.addEventListener("unhandledrejection", onRejection);
  const letGo = () => {
    options.target.removeEventListener("error", onError);
    options.target.removeEventListener("unhandledrejection", onRejection);
  };

  let loaded: Sdk | undefined;
  let starting = false;
  const capture = (sdk: Sdk, error: unknown, type?: "onerror" | "onunhandledrejection") => {
    try {
      if (type) sdk.captureException(error, { mechanism: { type, handled: false } });
      else sdk.captureException(error);
    } catch {
      // A failed reporter must not break the error fallback or other reports.
    }
  };
  const start = () => {
    if (starting || loaded) return;
    starting = true;
    void Promise.resolve()
      .then(options.load)
      .then((sdk) => {
        options.init(sdk);
        letGo();
        loaded = sdk;
        for (const { error, type } of early.splice(0)) capture(sdk, error, type);
      })
      .catch(() => {
        starting = false;
        letGo();
        early.length = 0;
      });
  };
  options.whenIdle(start);

  return {
    captureException(error) {
      if (loaded) capture(loaded, error);
      else {
        // Keep the explicit root error even when the buffer is full.
        if (early.length === EARLY_ERROR_LIMIT) early.shift();
        early.push({ error });
        start();
      }
    },
    onRouterTransitionStart(href, navigationType) {
      loaded?.captureRouterTransitionStart(href, navigationType);
    },
  };
}
