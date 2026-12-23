"use client";

import { useEffect, useRef, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { FacebookSdk, SignupAction } from "./signup-types";

/**
 * Launches Meta's **Embedded Signup** popup (docs ADR 20260802-whatsapp-embedded-signup) and hands
 * the one-time code and the account and phone-number ids it returns to a server action, which does
 * the token exchange; nothing sensitive is minted or held in the browser.
 */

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

export function EmbeddedSignupButton({
  appId,
  configId,
  connected,
  action,
}: {
  appId: string;
  configId: string;
  connected: boolean;
  /** Server action that exchanges the code; receives the three hidden fields. */
  action: SignupAction;
}) {
  const t = useStaffTranslations();
  const connectLabel = t(connected ? "whatsapp.signup.reconnect" : "whatsapp.signup.connect");
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Meta sends the ids and the code through two different channels that can
  // land in either order, so both are held until the pair is complete.
  const sessionRef = useRef<{ wabaId?: string; phoneNumberId?: string }>({});

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    // The ids arrive by postMessage rather than in the login callback.
    function onMessage(event: MessageEvent) {
      if (
        event.origin !== "https://www.facebook.com" &&
        event.origin !== "https://web.facebook.com"
      ) {
        return;
      }
      try {
        const parsed = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (parsed?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (parsed.event === "FINISH" || parsed.event === "FINISH_ONLY_WABA") {
          sessionRef.current = {
            wabaId: parsed.data?.waba_id,
            phoneNumberId: parsed.data?.phone_number_id,
          };
        }
      } catch {
        // A non-JSON message from Facebook is not ours to interpret.
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // allow-effects: over the limit when the rule was set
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

  function launch() {
    setNotice(null);
    const sdk = window.FB;
    if (!sdk) {
      setNotice(t("whatsapp.signup.blocked"));
      return;
    }
    sdk.login(
      (response) => {
        const code = response.authResponse?.code;
        const { wabaId, phoneNumberId } = sessionRef.current;
        // A shop that closes the popup gets no code — not an error, just a
        // decision, so it reads as cancelled rather than a failure.
        if (!code || !wabaId || !phoneNumberId) {
          setNotice(t("whatsapp.signup.cancelled"));
          return;
        }
        const form = formRef.current;
        if (!form) return;
        setField(form, "code", code);
        setField(form, "wabaId", wabaId);
        setField(form, "phoneNumberId", phoneNumberId);
        form.requestSubmit();
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, featureType: "", sessionInfoVersion: "3" },
      },
    );
  }

  return (
    <div>
      <form ref={formRef} action={action}>
        <input type="hidden" name="code" />
        <input type="hidden" name="wabaId" />
        <input type="hidden" name="phoneNumberId" />
        <SubmitButton pendingLabel={t("whatsapp.signup.connecting")} className="hidden">
          {connectLabel}
        </SubmitButton>
      </form>
      <button type="button" onClick={launch} disabled={!ready} className={buttonClass()}>
        {connectLabel}
      </button>
      {notice ? (
        <p className="mt-2 text-sm text-muted" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

function setField(form: HTMLFormElement, name: string, value: string) {
  const field = form.elements.namedItem(name);
  if (field instanceof HTMLInputElement) field.value = value;
}
