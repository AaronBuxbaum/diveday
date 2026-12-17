"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { QueryForm } from "@/components/ui/QueryForm";
import { SearchField } from "@/components/ui/search-field";
import { SHOP_MAIN_ID } from "../RouteFocus";

/**
 * **Today's arrival lookup**: "which boat is this diver on?", for the staffer at the desk with
 * somebody in front of them and no idea which departure they booked.
 */
export function ArrivalSearch({
  query,
  copy,
}: {
  query: string;
  copy: { label: string; placeholder: string };
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const clearSearchTimer = useCallback(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = null;
  }, []);

  useEffect(() => {
    setHydrated(true);
    const active = document.activeElement;
    const initialFocus =
      active === document.body ||
      active === document.getElementById(SHOP_MAIN_ID) ||
      active === searchRef.current?.closest("main")?.querySelector("h1");
    const bookingPanelRequested = new URLSearchParams(window.location.search).get("call");
    if (
      initialFocus &&
      !bookingPanelRequested &&
      !document.querySelector("#call-panel, [data-add-panel-heading], [role=dialog]")
    ) {
      searchRef.current?.focus({ preventScroll: true });
    }
    return () => {
      clearSearchTimer();
    };
  }, [clearSearchTimer]);

  /** Apply after a short pause, so a typed no-match never leaves stale results on screen. */
  function applySearchOnInput(event: FormEvent<HTMLInputElement>) {
    clearSearchTimer();
    const value = event.currentTarget.value.trim();
    if (value === "") {
      if (query !== "") formRef.current?.requestSubmit();
      return;
    }
    if (value === query) return;
    searchTimerRef.current = setTimeout(() => {
      formRef.current?.requestSubmit();
    }, 300);
  }

  // A router navigation, not a native GET submit — see `QueryForm`: a full
  // document reload put the staffer back at the top of the page every time.
  return (
    <QueryForm ref={formRef} onSubmitCapture={clearSearchTimer}>
      <SearchField
        ref={searchRef}
        id="arrival-search"
        name="q"
        label={copy.label}
        defaultValue={query}
        placeholder={copy.placeholder}
        onInput={applySearchOnInput}
        // The e2e suite waits on this before relying on clear-to-apply — the
        // deterministic signal that the handler above is live.
        data-hydrated={hydrated ? "true" : undefined}
      />
    </QueryForm>
  );
}
