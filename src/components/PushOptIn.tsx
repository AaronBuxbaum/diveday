"use client";

import { unstable_rethrow } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { applicationServerKey, pushSupport } from "@/lib/messages/web-push-key";

/** Every word this renders, resolved server-side — see AGENTS.md on copy. */
export interface PushOptInCopy {
  // copy-type-ok: there when the rule was set
  heading: string;
  // copy-type-ok: there when the rule was set
  body: string;
  // copy-type-ok: there when the rule was set
  enable: string;
  // copy-type-ok: there when the rule was set
  enabling: string;
  // copy-type-ok: there when the rule was set
  disable: string;
  // copy-type-ok: there when the rule was set
  on: string;
  // copy-type-ok: there when the rule was set
  unsupported: string;
  // copy-type-ok: there when the rule was set
  homeScreenHint: string;
  // copy-type-ok: there when the rule was set
  denied: string;
  // copy-type-ok: there when the rule was set
  error: string;
}

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Alerts on this phone: one switch per device per shop (ADR
 * 20261204-staff-alerts-follow-the-person), the only refresh trigger that
 * reaches a phone whose page is frozen.
 *
 * Permission is requested **only** behind this button. A permission prompt on
 * page load is the reliable way to get denied permanently, and a captain who
 * denies once cannot be asked again from the page.
 */
export function PushOptIn({
  publicKey,
  copy,
  subscribeAction,
  unsubscribeAction,
  isSubscribedAction,
  isUsedElsewhereAction,
}: {
  /** VAPID public key. Null when the server has no keys configured — the control hides. */
  publicKey: string | null;
  copy: PushOptInCopy;
  subscribeAction: (input: PushSubscriptionInput) => Promise<{ ok: boolean }>;
  unsubscribeAction: (endpoint: string) => Promise<{ ok: boolean; usedElsewhere: boolean }>;
  /** Whether this shop has alerts on for this device — see the effect below. */
  isSubscribedAction: (endpoint: string) => Promise<boolean>;
  /** Whether another shop still pushes to this device's browser subscription. */
  isUsedElsewhereAction: (endpoint: string) => Promise<boolean>;
}) {
  const [support, setSupport] = useState<
    "checking" | "supported" | "needs-home-screen" | "unsupported"
  >("checking");
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"denied" | "error" | null>(null);

  useEffect(() => {
    // Read support and current state on the client only: `pushSupport` reads
    // navigator/window, and the server render has neither.
    const state = pushSupport(window);
    setSupport(state);
    if (state !== "supported") return;
    void navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then(async (existing) => {
        // The browser subscription is origin-wide, and a row is per shop: a
        // staffer at two shops has one subscription and a row for each, so
        // only the server can say whether this shop's alerts are on.
        if (!existing) return false;
        return isSubscribedAction(existing.endpoint);
      })
      .then((on) => setSubscribed(on))
      .catch(() => setSubscribed(false));
  }, [isSubscribedAction]);

  const enable = useCallback(async () => {
    if (!publicKey) return;
    setBusy(true);
    setProblem(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setProblem("denied");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      // Reuse the existing browser subscription when there is one: it is
      // origin-wide, and re-subscribing would rotate the endpoint out from
      // under another shop's row.
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          // Required by Chrome and Edge, which reject the subscription outright
          // without it — so every push shows a notification, and the server side
          // coalesces to keep that from being noise.
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(publicKey),
        }));
      const json = subscription.toJSON();
      const result = await subscribeAction({
        endpoint: subscription.endpoint,
        p256dh: json.keys?.p256dh ?? "",
        auth: json.keys?.auth ?? "",
      });
      if (!result.ok) {
        // Don't leave the browser holding a subscription the server has no row
        // for, unless another shop relies on it.
        const others = await isUsedElsewhereAction(subscription.endpoint).catch(() => false);
        if (!others) await subscription.unsubscribe().catch(() => undefined);
        setProblem("error");
        return;
      }
      setSubscribed(true);
    } catch (error) {
      // An expired session ends the action in a redirect to sign-in; let it
      // navigate rather than painting "couldn't turn on" over it.
      unstable_rethrow(error);
      setProblem("error");
    } finally {
      setBusy(false);
    }
  }, [publicKey, subscribeAction, isUsedElsewhereAction]);

  const disable = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const { usedElsewhere } = await unsubscribeAction(subscription.endpoint);
        if (!usedElsewhere) await subscription.unsubscribe();
      }
      setSubscribed(false);
    } catch (error) {
      unstable_rethrow(error);
      setProblem("error");
    } finally {
      setBusy(false);
    }
  }, [unsubscribeAction]);

  // No keys configured server-side, or still deciding: render nothing rather
  // than a control that cannot work.
  if (!publicKey || support === "checking") return null;

  return (
    // No separator or spacing of its own: the page that places it owns them.
    <div>
      <h3 className="font-semibold">{copy.heading}</h3>
      <p className="mt-1 max-w-2xl text-muted text-sm leading-6">{copy.body}</p>
      {support === "supported" ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void (subscribed ? disable() : enable())}
            className={buttonClass({ variant: "secondary" })}
          >
            {busy ? copy.enabling : subscribed ? copy.disable : copy.enable}
          </button>
          {subscribed ? <span className="text-muted text-sm">{copy.on}</span> : null}
        </div>
      ) : (
        <p className="mt-3 text-muted text-sm">
          {support === "needs-home-screen" ? copy.homeScreenHint : copy.unsupported}
        </p>
      )}
      {/* Stays mounted so a problem is announced when it arrives, matching the
          manager's own live region above. */}
      <p className={problem ? "mt-2 font-medium text-sm" : ""} aria-live="polite">
        {problem === "denied" ? copy.denied : problem === "error" ? copy.error : ""}
      </p>
    </div>
  );
}
