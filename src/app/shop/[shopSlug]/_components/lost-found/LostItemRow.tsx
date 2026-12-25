"use client";

import { useActionState } from "react";
import { RowMenu } from "@/components/RowMenu";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { menuRowClass } from "@/components/ui/menu";
import type { LostItemResolution } from "@/features/day/lost-items";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { MessageChannel } from "@/lib/messages/channels";
import { lostItemRefusalText } from "./lost-item-refusals";

export type LostItemRowState =
  | { status: "told"; channel: MessageChannel }
  | { status: "resolved" }
  | { status: "refused"; reason: string };

export type LostItemRowItem = {
  id: string;
  description: string;
  status: LostItemResolution;
  ownerName: string | null;
  toldChannel: MessageChannel | null;
};

/**
 * One found item and what can be done with it (batch 4, J2): tell the diver
 * whose seat it was found at, once; mark it returned or discarded; or put a
 * resolved item back on the open list. Shared by the Boat tab and the shop's
 * open list, each binding its own `action`.
 */
export function LostItemRow({
  item,
  context,
  action,
  paper = false,
}: {
  item: LostItemRowItem;
  /** A line under the description, e.g. which departure — the shop list's. */
  context?: string;
  action: (state: LostItemRowState | undefined, formData: FormData) => Promise<LostItemRowState>;
  /** The trip packet's paper: the item and its facts, with no control. */
  paper?: boolean;
}) {
  const t = useStaffTranslations();
  const [state, formAction] = useActionState(action, undefined);
  const open = item.status === "open";
  const button = buttonClass({ variant: "secondary", size: "sm" });
  const facts = [
    context,
    item.ownerName ?? t("desk.lostFound.unclaimed"),
    item.toldChannel
      ? t("desk.lostFound.told", {
          channel: t(`desk.lostFound.channels.${item.toldChannel}`),
        })
      : null,
    item.status === "returned"
      ? t("desk.lostFound.statusReturned")
      : item.status === "discarded"
        ? t("desk.lostFound.statusDiscarded")
        : null,
  ].filter(Boolean);
  return (
    <li className="space-y-2 py-3" data-testid="lost-item">
      <div>
        <p className="font-medium">{item.description}</p>
        <p className="text-sm text-muted">{facts.join(" · ")}</p>
      </div>
      {paper ? null : (
        <form action={formAction} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="itemId" value={item.id} />
          {open ? (
            <>
              <SubmitButton
                name="intent"
                value="returned"
                pendingLabel={t("desk.lostFound.returned")}
                className={button}
              >
                {t("desk.lostFound.returned")}
              </SubmitButton>
              {item.ownerName && !item.toldChannel ? (
                <SubmitButton
                  name="intent"
                  value="tell"
                  pendingLabel={t("desk.lostFound.tell", { name: item.ownerName })}
                  className={buttonClass({ variant: "link", size: "sm" })}
                >
                  {t("desk.lostFound.tell", { name: item.ownerName })}
                </SubmitButton>
              ) : null}

              <RowMenu label={t("shared.shopSections.more")}>
                <SubmitButton
                  name="intent"
                  value="discarded"
                  pendingLabel={t("desk.lostFound.discarded")}
                  className={menuRowClass("danger", { gutter: false })}
                >
                  {t("desk.lostFound.discarded")}
                </SubmitButton>
              </RowMenu>
            </>
          ) : (
            <SubmitButton
              name="intent"
              value="open"
              pendingLabel={t("desk.lostFound.reopen")}
              className={button}
            >
              {t("desk.lostFound.reopen")}
            </SubmitButton>
          )}
          {state?.status === "refused" ? (
            <FormStatus>{lostItemRefusalText(t, state.reason)}</FormStatus>
          ) : null}
        </form>
      )}
    </li>
  );
}
