"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Copyable } from "@/components/Copyable";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { dockBoardAction } from "./actions";
import { type BoardLinkState, IDLE_BOARD_LINK_STATE } from "./board-panel-types";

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

/** Make, remake or turn off the shop's board link. */
export function DockBoardPanel({ on }: { on: boolean }) {
  const t = useStaffTranslations();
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
            label={t("dock.boardLinkLabel")}
            hint={t("dock.boardLinkOnce")}
            copyLabel={t("dock.boardCopy")}
            copiedLabel={t("words.did.copied")}
            failedLabel={t("dock.boardCopyFailed")}
          />
          <a
            href={state.url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ variant: "secondary" })}
          >
            {t("dock.boardOpen")}
          </a>
        </div>
      ) : null}
      <form action={formAction} className="flex flex-wrap items-center gap-3">
        <Submit
          label={live ? t("dock.boardRemake") : t("dock.boardMake")}
          busy={t("words.busy.saving")}
          intent="make"
          variant={live ? "secondary" : "primary"}
        />
        {live ? (
          <Submit
            label={t("dock.boardTurnOff")}
            busy={t("words.busy.saving")}
            intent="off"
            variant="ghost"
          />
        ) : null}
      </form>
      {live ? <p className="text-sm text-muted">{t("dock.boardRemakeHint")}</p> : null}
    </div>
  );
}
