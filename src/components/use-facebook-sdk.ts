"use client";

import { useEffect, useEffectEvent, useState } from "react";

/** The slice of the Facebook JS SDK the launcher calls. */
type FacebookSdk = {
  init(options: {
    appId: string;
    autoLogAppEvents: boolean;
    xfbml: boolean;
    version: string;
  }): void;
  login(
    callback: (response: { authResponse?: { code?: string } | null }) => void,
    options: Record<string, unknown>,
  ): void;
};

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_SRC = "https://connect.facebook.net/en_US/sdk.js";
const SDK_ELEMENT_ID = "facebook-jssdk";

/** Pinned to the same Graph version the send path uses. */
const SDK_GRAPH_VERSION = "v23.0";

const FACEBOOK_ORIGINS = ["https://www.facebook.com", "https://web.facebook.com"];

/** Loads Meta's SDK, answers whether it is ready, and hands on what its popup posts back. */
export function useFacebookSdk(appId: string, onMessage: (data: unknown) => void): boolean {
  const [ready, setReady] = useState(false);
  const receive = useEffectEvent(onMessage);

  useEffect(() => {
    function onPosted(event: MessageEvent) {
      if (FACEBOOK_ORIGINS.includes(event.origin)) receive(event.data);
    }
    window.addEventListener("message", onPosted);
    return () => window.removeEventListener("message", onPosted);
  }, []);

  useEffect(() => {
    if (window.FB) {
      setReady(true);
      return;
    }
    window.fbAsyncInit = () => {
      window.FB?.init({
        appId,
        autoLogAppEvents: true,
        xfbml: false,
        version: SDK_GRAPH_VERSION,
      });
      setReady(true);
    };
    if (document.getElementById(SDK_ELEMENT_ID)) return;
    const script = document.createElement("script");
    script.id = SDK_ELEMENT_ID;
    script.src = SDK_SRC;
    script.async = true;
    script.crossOrigin = "anonymous";
    document.body.appendChild(script);
  }, [appId]);

  return ready;
}
