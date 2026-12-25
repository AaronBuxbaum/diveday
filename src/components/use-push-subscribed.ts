"use client";

import { useEffect, useState } from "react";
import { pushSupport } from "@/lib/messages/web-push-key";

export function usePushSubscribed(isSubscribedAction: (endpoint: string) => Promise<boolean>) {
  const [support, setSupport] = useState<
    "checking" | "supported" | "needs-home-screen" | "unsupported"
  >("checking");
  const [subscribed, setSubscribed] = useState(false);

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

  return { support, subscribed, setSubscribed };
}
