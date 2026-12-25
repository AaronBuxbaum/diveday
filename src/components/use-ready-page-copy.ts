"use client";

import { useEffect, useState } from "react";
import {
  forgetReadyPageCopy,
  forgetThisReadyPage,
  keepReadyPageOnDevice,
} from "@/lib/boarding/ready-offline";
import { useOnline } from "./use-online";

export type KeptReadyCopy = "no" | "kept" | "removed" | "removeFailed";

/** Keeps this page's offline snapshot on the device once it is open with signal. */
export function useKeptReadyCopy(): {
  copy: KeptReadyCopy;
  online: boolean;
  remove: () => Promise<void>;
} {
  const online = useOnline();
  const [copy, setCopy] = useState<KeptReadyCopy>("no");
  useEffect(() => {
    let live = true;
    if (navigator.onLine) {
      void keepReadyPageOnDevice().then((kept) => {
        if (live && kept) setCopy((now) => (now === "no" ? "kept" : now));
      });
    } else {
      // A page already open when the signal went: its copy is the one kept.
      setCopy("kept");
    }
    return () => {
      live = false;
    };
  }, []);
  const remove = async () => {
    setCopy((await forgetReadyPageCopy()) ? "removed" : "removeFailed");
  };
  return { copy, online, remove };
}

/** Forgets this page's offline snapshot as soon as the component appears. */
export function useForgottenReadyCopy(): "pending" | "forgotten" | "failed" {
  const [state, setState] = useState<"pending" | "forgotten" | "failed">("pending");
  useEffect(() => {
    void forgetThisReadyPage().then((ok) => setState(ok ? "forgotten" : "failed"));
  }, []);
  return state;
}
