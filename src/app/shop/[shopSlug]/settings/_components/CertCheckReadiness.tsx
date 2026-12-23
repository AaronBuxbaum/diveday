"use client";

import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { buttonClass, proseLinkClass } from "@/components/ui/button";
import {
  requestExtensionHello,
  requestPadiSession,
  useCertCheckExtensionPresence,
} from "@/components/useCertCheckExtension";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import {
  EXTENSION_STORE_URL,
  type ExtensionHello,
  MIN_EXTENSION_VERSION,
  type PadiSession,
} from "@/lib/certifications/cert-check-extension";
import { type CertCheckReadiness, certCheckReadiness } from "./cert-check-readiness";

const PADI_SIGN_IN_URL = "https://pro.padi.com/";

const PADI_STATE_KEYS: Record<PadiSession | "off", StaffMessageKey> = {
  signed_in: "settings.main.certCheck.padiStates.signedIn",
  signed_out: "settings.main.certCheck.padiStates.signedOut",
  no_tab: "settings.main.certCheck.padiStates.noTab",
  no_access: "settings.main.certCheck.padiStates.noAccess",
  off: "settings.main.certCheck.padiStates.off",
};

const ReadinessContext = createContext<CertCheckReadiness | null>(null);

/**
 * **The Card checks row, worked out when Settings loads**: whether this
 * browser has the extension, which agencies a check can run with now, and
 * PADI's sign-in, asked of the extension once (opening nothing) and shared by
 * the row's value and its body. A phone never has the extension, so the row
 * is not drawn below the tablet width.
 */
export function CertCheckReadinessProvider({
  agencies,
  padiOn,
  children,
}: {
  agencies: readonly { key: string; name: string }[];
  padiOn: boolean;
  children: ReactNode;
}) {
  const presence = useCertCheckExtensionPresence();
  const [hello, setHello] = useState<ExtensionHello | null | undefined>(undefined);
  const [padi, setPadi] = useState<PadiSession | null | undefined>(undefined);
  const current = presence.state === "current";
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!current) return;
    let live = true;
    void (async () => {
      const answer = await requestExtensionHello();
      if (!live) return;
      setHello(answer);
      if (!answer || !padiOn) return;
      const session = await requestPadiSession();
      if (live) setPadi(session);
    })();
    return () => {
      live = false;
    };
  }, [current, padiOn]);
  const readiness = certCheckReadiness({ presence, hello, padi, padiOn, agencies });
  return (
    <div className="hidden md:block">
      <ReadinessContext.Provider value={readiness}>{children}</ReadinessContext.Provider>
    </div>
  );
}

/** The row's value: "Ready for NAUI, SDI, GUE, CMAS · PADI: signed in". */
export function CertCheckReadinessLine() {
  const t = useStaffTranslations();
  const readiness = useContext(ReadinessContext);
  if (!readiness) return null;
  switch (readiness.state) {
    case "absent":
      return <>{t("settings.main.certCheck.notAdded")}</>;
    case "outdated":
      return (
        <>
          {t("settings.main.certCheck.outdated", {
            version: readiness.version,
            minimum: MIN_EXTENSION_VERSION,
          })}
        </>
      );
    case "asking":
      return <>{t("settings.main.certCheck.added", { version: readiness.version })}</>;
    case "silent":
      return <>{t("settings.main.certCheck.silent")}</>;
    case "current": {
      const agencies =
        readiness.ready.length > 0
          ? t("settings.main.certCheck.readyFor", { agencies: readiness.ready.join(", ") })
          : t("settings.main.certCheck.notReady");
      const padi =
        readiness.padi === "unknown"
          ? null
          : t("settings.main.certCheck.padiLine", { state: t(PADI_STATE_KEYS[readiness.padi]) });
      return <>{padi ? `${agencies} · ${padi}` : agencies}</>;
    }
  }
}

/**
 * The one next step the row's state asks for: add the extension, update it,
 * let it on an agency's site, or sign in to PADI. Nothing when all is ready.
 */
export function CertCheckReadinessFixes() {
  const t = useStaffTranslations();
  const readiness = useContext(ReadinessContext);
  if (!readiness) return null;
  if (readiness.state === "absent") {
    return EXTENSION_STORE_URL ? (
      <a
        href={EXTENSION_STORE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={`${buttonClass({ variant: "secondary" })} mt-4`}
      >
        {t("settings.main.certCheck.install")}
      </a>
    ) : null;
  }
  if (readiness.state === "outdated") {
    return <p className="mt-4 text-sm">{t("settings.main.certCheck.updateSteps")}</p>;
  }
  if (readiness.state !== "current") return null;
  const fixes: ReactNode[] = readiness.blocked.map((agency) => (
    <li key={agency}>{t("settings.certChecks.allowSite", { agency })}</li>
  ));
  if (readiness.padi === "no_access") {
    fixes.push(<li key="padi">{t("settings.certChecks.allowSite", { agency: "PADI" })}</li>);
  }
  if (readiness.padi === "signed_out" || readiness.padi === "no_tab") {
    fixes.push(
      <li key="padi">
        {t("settings.main.certCheck.padiSignIn")}{" "}
        <a
          href={PADI_SIGN_IN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={proseLinkClass}
        >
          {t("settings.main.certCheck.padiOpen")}
        </a>
      </li>,
    );
  }
  return fixes.length > 0 ? <ul className="mt-4 space-y-2 text-sm">{fixes}</ul> : null;
}
