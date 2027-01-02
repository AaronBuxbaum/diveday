"use client";

import { useEffect, useState } from "react";
import type { ExtensionHello, PadiSession } from "@/lib/certifications/cert-check-extension";
import { requestExtensionHello, requestPadiSession } from "./useCertCheckExtension";

/** Asks the extension which copy it is and, with `padiOn`, whether PADI is signed in: once each. */
export function useCertCheckAnswers(current: boolean, padiOn: boolean) {
  const [hello, setHello] = useState<ExtensionHello | null | undefined>(undefined);
  const [padi, setPadi] = useState<PadiSession | null | undefined>(undefined);
  useEffect(() => {
    if (!current) return;
    let live = true;
    const isLive = () => live;
    void (async () => {
      const answer = await requestExtensionHello();
      if (!isLive()) return;
      setHello(answer);
      if (!answer || !padiOn) return;
      const session = await requestPadiSession();
      if (isLive()) setPadi(session);
    })();
    return () => {
      live = false;
    };
  }, [current, padiOn]);
  return { hello, padi };
}
