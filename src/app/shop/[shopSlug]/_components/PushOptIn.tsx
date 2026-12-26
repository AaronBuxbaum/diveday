"use client";

import { unstable_rethrow } from "next/navigation";
import { useCallback, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { usePushSubscribed } from "@/components/use-push-subscribed";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { applicationServerKey } from "@/lib/messages/web-push-key";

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
  subscribeAction,
  unsubscribeAction,
  isSubscribedAction,
  isUsedElsewhereAction,
}: {
  /** VAPID public key. Null when the server has no keys configured — the control hides. */
  publicKey: string | null;
  subscribeAction: (input: PushSubscriptionInput) => Promise<{ ok: boolean }>;
  unsubscribeAction: (endpoint: string) => Promise<{ ok: boolean; usedElsewhere: boolean }>;
  /** Whether this shop has alerts on for this device — read by `usePushSubscribed`. */
  isSubscribedAction: (endpoint: string) => Promise<boolean>;
  /** Whether another shop still pushes to this device's browser subscription. */
  isUsedElsewhereAction: (endpoint: string) => Promise<boolean>;
}) {
  const t = useStaffTranslations();
  const { support, subscribed, setSubscribed } = usePushSubscribed(isSubscribedAction);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"denied" | "error" | null>(null);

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
  }, [publicKey, subscribeAction, isUsedElsewhereAction, setSubscribed]);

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
  }, [unsubscribeAction, setSubscribed]);

  // No keys configured server-side, or still deciding: render nothing rather
  // than a control that cannot work.
  if (!publicKey || support === "checking") return null;

  return (
    // No separator or spacing of its own: the page that places it owns them.
    <div>
      <h3 className="font-semibold">{t("trips.offlineManifestManager.pushHeading")}</h3>
      <p className="mt-1 max-w-2xl text-muted text-sm leading-6">
        {t("trips.offlineManifestManager.pushBody")}
      </p>
      {support === "supported" ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <TapButton
            disabled={busy}
            onClick={() => void (subscribed ? disable() : enable())}
            className={buttonClass({ variant: "secondary" })}
          >
            {busy
              ? t("trips.offlineManifestManager.pushEnabling")
              : subscribed
                ? t("trips.offlineManifestManager.pushDisable")
                : t("trips.offlineManifestManager.pushEnable")}
          </TapButton>
          {subscribed ? (
            <span className="text-muted text-sm">{t("trips.offlineManifestManager.pushOn")}</span>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-muted text-sm">
          {support === "needs-home-screen"
            ? t("trips.offlineManifestManager.pushHomeScreenHint")
            : t("trips.offlineManifestManager.pushUnsupported")}
        </p>
      )}
      {/* Stays mounted so a problem is announced when it arrives, matching the
          manager's own live region above. */}
      <p className={problem ? "mt-2 font-medium text-sm" : ""} aria-live="polite">
        {problem === "denied"
          ? t("trips.offlineManifestManager.pushDenied")
          : problem === "error"
            ? t("trips.offlineManifestManager.pushError")
            : ""}
      </p>
    </div>
  );
}
