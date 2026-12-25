"use client";

import { type ReactNode, useCallback, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { MENU_PANEL } from "@/components/ui/menu";
import { TapButton } from "@/components/ui/TapButton";
import { useRowOverflow } from "@/components/use-row-overflow";
import { useMenuDismissal } from "@/components/useMenuDismissal";

/** Keep actions visible until their actual widths no longer fit the available row. */
export function OverflowActions({
  primary,
  label,
  children,
}: {
  primary: ReactNode;
  label: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLDivElement>(null);
  const rest = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const overflow = useRowOverflow({ row: root, lead: first, rest, unfolded: open });
  if (open && !overflow) setOpen(false);
  const close = useCallback(() => setOpen(false), []);
  useMenuDismissal({ open, close, inside: [root], returnFocus: trigger });

  const toggle = () => {
    // The menu is inert until it is drawn open, so its first action can take the cursor only then.
    flushSync(() => setOpen(!open));
    if (!open)
      rest.current?.querySelector<HTMLElement>("a, button")?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={root}
      data-overflow-actions=""
      className="relative flex w-full min-w-0 items-center gap-x-8 gap-y-2"
    >
      <div ref={first} className="shrink-0">
        {primary}
      </div>
      {overflow ? (
        <TapButton
          ref={trigger}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={toggle}
          className={buttonClass({ variant: "secondary", size: "sm", className: "gap-2" })}
        >
          {label}
          <DisclosureCaret direction="down" className={open ? "rotate-180" : ""} />
        </TapButton>
      ) : null}
      <div
        ref={rest}
        id={panelId}
        inert={overflow && !open ? true : undefined}
        aria-hidden={overflow && !open ? true : undefined}
        className={
          overflow
            ? open
              ? `absolute start-0 top-full z-20 mt-1 flex w-64 max-w-full flex-col px-2 ${MENU_PANEL} [&_a]:w-full [&_a]:justify-start [&_button]:w-full [&_button]:justify-start`
              : "invisible pointer-events-none absolute flex w-max flex-nowrap items-center gap-x-8"
            : "flex w-max shrink-0 flex-nowrap items-center gap-x-8"
        }
      >
        {children}
      </div>
    </div>
  );
}
