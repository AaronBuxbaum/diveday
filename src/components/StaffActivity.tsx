"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { buttonClass } from "@/components/ui/button";
import { LAYER_LOCK_CLASS } from "@/components/ui/layer";
import { TapButton } from "@/components/ui/TapButton";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { useFocusTrap } from "@/components/useFocusTrap";
import type { StaffMessages } from "@/i18n/staff-messages";
import { STAFF_IDLE_LIMIT_MS } from "@/lib/accounts/session-idle";
import { fieldOf } from "@/lib/platform/unknown-value";

const INPUT_GAP_MS = 60_000;

function coverPage(onLocked: (locked: boolean) => void) {
  let removed = false;
  let isLocked = false;
  const root = document.createElement("div");
  // An empty block after a named print page creates a trailing blank sheet.
  // The portal still hosts the fixed lock dialog without its own layout box.
  root.style.display = "contents";
  // Unlike data-staff-session-lock this stays, so a focus request that lands
  // while the closing dialog still holds focus can tell that focus is ours.
  root.setAttribute("data-staff-session-root", "");
  document.body.append(root);
  const previousInert = new Map<HTMLElement, boolean>();
  const coverBody = () => {
    for (const child of document.body.children) {
      if (!(child instanceof HTMLElement) || child === root) continue;
      if (!previousInert.has(child)) previousInert.set(child, child.inert);
      child.inert = true;
    }
    // Other dialogs share z-50. Put the lock after every existing portal and
    // keep it last if another portal is mounted while the page is locked.
    if (document.body.lastElementChild !== root) document.body.append(root);
  };
  const observer = new MutationObserver(() => {
    if (isLocked) coverBody();
  });
  observer.observe(document.body, { childList: true });
  const lock = (value: boolean) => {
    if (removed) return;
    // Print protection must start before React commits the lock dialog.
    root.toggleAttribute("data-staff-session-lock", value);
    isLocked = value;
    if (value) coverBody();
    else {
      for (const [element, wasInert] of previousInert) element.inert = wasInert;
      previousInert.clear();
      document.dispatchEvent(new Event("staff-session-unlocked"));
    }
    onLocked(value);
  };
  const remove = () => {
    removed = true;
    observer.disconnect();
    for (const [element, wasInert] of previousInert) element.inert = wasInert;
    root.remove();
  };
  return { root, lock, isLocked: () => isLocked, remove };
}

function watchSession(
  sessionId: string,
  {
    setLocked,
    setPortal,
    setRetry,
  }: {
    setLocked: (locked: boolean) => void;
    setPortal: (root: HTMLElement) => void;
    setRetry: (retry: () => () => void) => void;
  },
) {
  let stopped = false;
  const cover = coverPage(setLocked);
  setPortal(cover.root);
  let timer: ReturnType<typeof setTimeout>;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let lastSent = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | undefined;
  let generation = 0;
  const superseded = (version: number) => stopped || version !== generation;
  const headers = { "x-staff-session": sessionId };
  const schedule = (remainingMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void check(), Math.max(0, remainingMs));
  };
  // A quiet read of the server's deadline. The page stays as it is unless the
  // server says the session has ended; a failed or slow read changes nothing.
  const check = async () => {
    const version = ++generation;
    try {
      await inFlight;
      if (superseded(version)) return;
      const started = performance.now();
      const response = await fetch("/api/staff-activity", { headers, cache: "no-store" });
      if (superseded(version)) return;
      if (response.status === 401) return cover.lock(true);
      if (!response.ok) return;
      const body: unknown = await response.json();
      if (superseded(version)) return;
      const remainingMs = fieldOf(body, "remainingMs");
      if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs)) return;
      const remaining = remainingMs - (performance.now() - started);
      if (remaining <= 0) return cover.lock(true);
      if (cover.isLocked()) cover.lock(false);
      schedule(remaining);
    } catch {
      // Offline or a server blip: keep showing what is on screen.
    }
  };
  const send = () => {
    if (!pending || stopped || cover.isLocked()) return;
    pending = false;
    lastSent = performance.now();
    const started = lastSent;
    const version = generation;
    inFlight = fetch("/api/staff-activity", { method: "POST", headers, keepalive: true })
      .then((response) => {
        if (stopped) return;
        if (response.status === 401) {
          generation++;
          cover.lock(true);
        } else if (response.ok && version === generation)
          schedule(Math.max(0, STAFF_IDLE_LIMIT_MS - (performance.now() - started)));
      })
      .catch(() => {});
  };
  const input = (event: Event) => {
    if (!event.isTrusted || cover.isLocked()) return;
    pending = true;
    const wait = Math.max(0, INPUT_GAP_MS - (performance.now() - lastSent));
    if (wait === 0) send();
    else if (!trailing)
      trailing = setTimeout(() => {
        trailing = undefined;
        send();
      }, wait);
  };
  const flush = () => {
    if (trailing) clearTimeout(trailing);
    trailing = undefined;
    send();
  };
  const visible = () => {
    if (document.visibilityState === "visible") void check();
  };
  document.addEventListener("pointerdown", input, true);
  document.addEventListener("keydown", input, true);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("pagehide", flush);
  setRetry(() => () => void check());
  // Learn the live deadline in the background and schedule the lock for it.
  void check();
  return () => {
    flush();
    stopped = true;
    cover.remove();
    clearTimeout(timer);
    if (trailing) clearTimeout(trailing);
    document.removeEventListener("pointerdown", input, true);
    document.removeEventListener("keydown", input, true);
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("pagehide", flush);
  };
}

/** Input renews only this session. Background reads never do. */
export function StaffActivity({
  sessionId,
  copy,
}: {
  sessionId: string;
  copy: StaffMessages["shared"]["sessionIdle"];
}) {
  const [locked, setLocked] = useState(false);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(locked, dialogRef);

  useEffect(() => watchSession(sessionId, { setLocked, setPortal, setRetry }), [sessionId]);

  const dialog =
    locked && portal
      ? createPortal(
          <div
            ref={dialogRef}
            className={LAYER_LOCK_CLASS}
            data-staff-session-lock
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="staff-session-title"
            aria-describedby="staff-session-description"
            tabIndex={-1}
          >
            <div className="space-y-4 text-center">
              <h1 id="staff-session-title" className={SECTION_TITLE_CLASS}>
                {copy.title}
              </h1>
              <p id="staff-session-description">{copy.body}</p>
              <div className="flex justify-center gap-3">
                <TapButton
                  className={buttonClass({ variant: "secondary" })}
                  onClick={() => retry?.()}
                >
                  {copy.retry}
                </TapButton>
                <a className={buttonClass()} href="/sign-in?session=ended">
                  {copy.signIn}
                </a>
              </div>
            </div>
          </div>,
          portal,
        )
      : null;
  return <>{dialog}</>;
}
