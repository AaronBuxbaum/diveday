"use client";

import { type InputEvent, useRef } from "react";
import { QueryForm } from "@/components/ui/QueryForm";
import { SearchField } from "@/components/ui/search-field";
import { useDebouncedCall } from "@/components/use-debounced-call";
import { useHydrated } from "@/components/use-hydrated";
import { useOnArrival } from "@/components/use-on-arrival";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { SHOP_MAIN_ID } from "../RouteFocus";

/**
 * **Today's arrival lookup**: "which boat is this diver on?", for the staffer at the desk with
 * somebody in front of them and no idea which departure they booked.
 */
export function ArrivalSearch({ query }: { query: string }) {
  const t = useStaffTranslations();
  const searchRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const search = useDebouncedCall(300);
  const hydrated = useHydrated();

  useOnArrival(() => {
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
  });

  /** Apply after a short pause, so a typed no-match never leaves stale results on screen. */
  function applySearchOnInput(event: InputEvent<HTMLInputElement>) {
    search.cancel();
    const value = event.currentTarget.value.trim();
    if (value === "") {
      if (query !== "") formRef.current?.requestSubmit();
      return;
    }
    if (value === query) return;
    search.call(() => formRef.current?.requestSubmit());
  }

  // A router navigation, not a native GET submit — see `QueryForm`: a full
  // document reload put the staffer back at the top of the page every time.
  return (
    <QueryForm ref={formRef} onSubmitCapture={search.cancel}>
      <SearchField
        ref={searchRef}
        id="arrival-search"
        name="q"
        label={t("shopHome.arrivals.label")}
        defaultValue={query}
        placeholder={t("shopHome.arrivals.placeholder")}
        onInput={applySearchOnInput}
        // The e2e suite waits on this before relying on clear-to-apply — the
        // deterministic signal that the handler above is live.
        data-hydrated={hydrated ? "true" : undefined}
      />
    </QueryForm>
  );
}
