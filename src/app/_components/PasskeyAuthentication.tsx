"use client";

import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import {
  beginPasskeySignInAction,
  beginPasskeyStepUpAction,
  completePasskeySignInAction,
  completePasskeyStepUpAction,
} from "@/app/actions/passkeys";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useHydrated } from "@/components/use-hydrated";
import { browserSupportsPasskeys } from "@/features/accounts/passkeys";

export function PasskeyAuthentication({
  label,
  pendingLabel,
  errorLabel,
  stepUp,
}: {
  label: string;
  pendingLabel: string;
  errorLabel: string;
  stepUp?: { purpose: string; returnTo: string };
}) {
  const supported = useHydrated() && browserSupportsPasskeys(window);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  if (!supported) return null;
  return (
    <div>
      <TapButton
        disabled={pending}
        className={buttonClass({ variant: "link", flush: true })}
        onClick={() => {
          if (pending) return;
          setFailed(false);
          startTransition(async () => {
            try {
              const options = stepUp
                ? await beginPasskeyStepUpAction(stepUp.purpose)
                : await beginPasskeySignInAction();
              if (!options) {
                setFailed(true);
                return;
              }
              const { startAuthentication } = await import("@simplewebauthn/browser");
              const response = await startAuthentication({ optionsJSON: options });
              const result = stepUp
                ? await completePasskeyStepUpAction(stepUp.purpose, stepUp.returnTo, response)
                : await completePasskeySignInAction(response);
              if (result === false) setFailed(true);
            } catch (error) {
              unstable_rethrow(error);
              setFailed(true);
            }
          });
        }}
      >
        {pending ? pendingLabel : label}
      </TapButton>
      {failed ? <FormStatus tone="danger">{errorLabel}</FormStatus> : null}
    </div>
  );
}
