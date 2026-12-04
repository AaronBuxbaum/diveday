"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Copyable } from "@/components/Copyable";
import { buttonClass } from "@/components/ui/button";
import { dockBoardAction } from "./actions";
import { type BoardLinkState, IDLE_BOARD_LINK_STATE } from "./board-panel-types";

export type DockBoardPanelWords = {
  make: string;
  remake: string;
  remakeHint: string;
  turnOff: string;
  busy: string;
  linkLabel: string;
  linkOnce: string;
  open: string;
  copy: string;
  copied: string;
  copyFailed: string;
};

function Submit({
  label,
  busy,
  intent,
  variant,
}: {
  label: string;
  busy: string;
  intent: "make" | "off";
  variant: "primary" | "secondary" | "ghost";
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      name="intent"
      value={intent}
      disabled={pending}
      aria-busy={pending}
      className={buttonClass({ variant })}
    >
      {pending ? busy : label}
    </button>
  );
}

/**
 * Make, remake or turn off the shop's board link. The link itself is shown
 * only in the answer that made it: the server keeps its digest, not the link.
 */
export function DockBoardPanel({ on, words }: { on: boolean; words: DockBoardPanelWords }) {
  const [state, formAction] = useActionState<BoardLinkState, FormData>(
    dockBoardAction,
    IDLE_BOARD_LINK_STATE,
  );
  const live = state.status === "made" || (on && state.status !== "off");
  return (
    <div className="space-y-5">
      {state.status === "made" ? (
        <div className="space-y-3">
          <Copyable
            value={state.url}
            label={words.linkLabel}
            hint={words.linkOnce}
            copyLabel={words.copy}
            copiedLabel={words.copied}
            failedLabel={words.copyFailed}
          />
          <a
            href={state.url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ variant: "secondary" })}
          >
            {words.open}
          </a>
        </div>
      ) : null}
      <form action={formAction} className="flex flex-wrap items-center gap-3">
        <Submit
          label={live ? words.remake : words.make}
          busy={words.busy}
          intent="make"
          variant={live ? "secondary" : "primary"}
        />
        {live ? (
          <Submit label={words.turnOff} busy={words.busy} intent="off" variant="ghost" />
        ) : null}
      </form>
      {live ? <p className="text-sm text-muted">{words.remakeHint}</p> : null}
    </div>
  );
}
