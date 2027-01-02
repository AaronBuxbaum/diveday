"use client";

import { useRef, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { useFacebookSdk } from "@/components/use-facebook-sdk";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { fieldOf } from "@/lib/platform/unknown-value";
import type { SignupAction } from "./signup-types";

/**
 * Launches Meta's **Embedded Signup** popup (docs ADR 20260802-whatsapp-embedded-signup) and hands
 * the one-time code and the account and phone-number ids it returns to a server action, which does
 * the token exchange; nothing sensitive is minted or held in the browser.
 */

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
  const [notice, setNotice] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Meta sends the ids and the code through two different channels that can
  // land in either order, so both are held until the pair is complete.
  const sessionRef = useRef<{ wabaId?: string; phoneNumberId?: string }>({});

  // The ids arrive by postMessage rather than in the login callback.
  const ready = useFacebookSdk(appId, (data) => {
    const finished = finishedSignup(data);
    if (finished) sessionRef.current = finished;
  });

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
      <TapButton onClick={launch} disabled={!ready} className={buttonClass()}>
        {connectLabel}
      </TapButton>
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

function signupId(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function finishedSignup(data: unknown): { wabaId?: string; phoneNumberId?: string } | null {
  try {
    const parsed: unknown = typeof data === "string" ? JSON.parse(data) : data;
    if (fieldOf(parsed, "type") !== "WA_EMBEDDED_SIGNUP") return null;
    const event = fieldOf(parsed, "event");
    if (event !== "FINISH" && event !== "FINISH_ONLY_WABA") return null;
    const ids = fieldOf(parsed, "data");
    return {
      wabaId: signupId(fieldOf(ids, "waba_id")),
      phoneNumberId: signupId(fieldOf(ids, "phone_number_id")),
    };
  } catch {
    // A non-JSON message from Facebook is not ours to interpret.
    return null;
  }
}
