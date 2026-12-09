// i18n-exempt-file: every visible label arrives as an already-translated prop.
"use client";

import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { buttonClass, proseLinkClass } from "@/components/ui/button";
import {
  requestExtensionHello,
  requestPadiSession,
  useCertCheckExtensionPresence,
} from "@/components/useCertCheckExtension";
import { fill } from "@/i18n/fill";
import {
  EXTENSION_STORE_URL,
  type ExtensionHello,
  MIN_EXTENSION_VERSION,
  type PadiSession,
} from "@/lib/certifications/cert-check-extension";
import { type CertCheckReadiness, certCheckReadiness } from "./cert-check-readiness";

export type CertCheckReadinessCopy = {
  /** A template: `{version}`. */
  added: string;
  notAdded: string;
  /** A template: `{version}` and `{minimum}`. */
  outdated: string;
  /** A template: `{agencies}`. */
  readyFor: string;
  notReady: string;
  /** A template: `{state}`. */
  padiLine: string;
  padiStates: Record<PadiSession | "off", string>;
  silent: string;
  /** A template: `{agency}`. */
  allowSite: string;
  padiSignIn: string;
  padiOpen: string;
  updateSteps: string;
  install: string;
};

const PADI_SIGN_IN_URL = "https://pro.padi.com/";

const ReadinessContext = createContext<{
  readiness: CertCheckReadiness;
  copy: CertCheckReadinessCopy;
} | null>(null);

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
  copy,
  children,
}: {
  agencies: readonly { key: string; name: string }[];
  padiOn: boolean;
  copy: CertCheckReadinessCopy;
  children: ReactNode;
}) {
  const presence = useCertCheckExtensionPresence();
  const [hello, setHello] = useState<ExtensionHello | null | undefined>(undefined);
  const [padi, setPadi] = useState<PadiSession | null | undefined>(undefined);
  const current = presence.state === "current";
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
      <ReadinessContext.Provider value={{ readiness, copy }}>{children}</ReadinessContext.Provider>
    </div>
  );
}

/** The row's value: "Ready for NAUI, SDI, GUE, CMAS · PADI: signed in". */
export function CertCheckReadinessLine() {
  const context = useContext(ReadinessContext);
  if (!context) return null;
  const { readiness, copy } = context;
  switch (readiness.state) {
    case "absent":
      return <>{copy.notAdded}</>;
    case "outdated":
      return (
        <>{fill(copy.outdated, { version: readiness.version, minimum: MIN_EXTENSION_VERSION })}</>
      );
    case "asking":
      return <>{fill(copy.added, { version: readiness.version })}</>;
    case "silent":
      return <>{copy.silent}</>;
    case "current": {
      const agencies =
        readiness.ready.length > 0
          ? fill(copy.readyFor, { agencies: readiness.ready.join(", ") })
          : copy.notReady;
      const padi =
        readiness.padi === "unknown"
          ? null
          : fill(copy.padiLine, { state: copy.padiStates[readiness.padi] });
      return <>{padi ? `${agencies} · ${padi}` : agencies}</>;
    }
  }
}

/**
 * The one next step the row's state asks for: add the extension, update it,
 * let it on an agency's site, or sign in to PADI. Nothing when all is ready.
 */
export function CertCheckReadinessFixes() {
  const context = useContext(ReadinessContext);
  if (!context) return null;
  const { readiness, copy } = context;
  if (readiness.state === "absent") {
    return EXTENSION_STORE_URL ? (
      <a
        href={EXTENSION_STORE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={`${buttonClass({ variant: "secondary" })} mt-4`}
      >
        {copy.install}
      </a>
    ) : null;
  }
  if (readiness.state === "outdated") {
    return <p className="mt-4 text-sm">{copy.updateSteps}</p>;
  }
  if (readiness.state !== "current") return null;
  const fixes: ReactNode[] = readiness.blocked.map((agency) => (
    <li key={agency}>{fill(copy.allowSite, { agency })}</li>
  ));
  if (readiness.padi === "no_access") {
    fixes.push(<li key="padi">{fill(copy.allowSite, { agency: "PADI" })}</li>);
  }
  if (readiness.padi === "signed_out" || readiness.padi === "no_tab") {
    fixes.push(
      <li key="padi">
        {copy.padiSignIn}{" "}
        <a
          href={PADI_SIGN_IN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={proseLinkClass}
        >
          {copy.padiOpen}
        </a>
      </li>,
    );
  }
  return fixes.length > 0 ? <ul className="mt-4 space-y-2 text-sm">{fixes}</ul> : null;
}
