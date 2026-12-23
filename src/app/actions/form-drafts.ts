"use server";

import { z } from "zod";
import type { DiveDaySession } from "@/db/accounts/auth";
import { discardFormDraft, recordFormDraft } from "@/features/platform/form-drafts";
import { defineAnswer } from "@/features/platform/server-action";
import { isFormDraftKind } from "@/lib/platform/form-drafts";

type DraftOrigin = Pick<DiveDaySession["user"], "shopId" | "personId" | "sessionId">;

function sameOrigin(draftOrigin: DraftOrigin, session: DiveDaySession): boolean {
  return (
    draftOrigin.shopId === session.user.shopId &&
    draftOrigin.personId === session.user.personId &&
    draftOrigin.sessionId === session.user.sessionId
  );
}

/**
 * The two moves of a form draft (ADR 20260906-before-you-ask, decision 3): keep what was typed, and
 * Start over.
 */
const origin = z.custom<DraftOrigin>((value) => typeof value === "object" && value !== null);

export const saveFormDraftAction = defineAnswer({
  gate: "staff",
  bound: origin,
  takes: "args",
  input: z.tuple([z.string(), z.custom<Array<[string, string]>>()]),
  invalid: () => undefined,
  run: async ({ session, db }, [form, fields], bound): Promise<void> => {
    if (!isFormDraftKind(form) || !sameOrigin(bound, session)) return;
    await recordFormDraft(db, {
      shopId: session.user.shopId,
      personId: session.user.personId,
      form,
      fields,
    });
  },
});

export const discardFormDraftAction = defineAnswer({
  gate: "staff",
  bound: origin,
  takes: "args",
  input: z.tuple([z.string()]),
  invalid: () => undefined,
  run: async ({ session, db }, [form], bound): Promise<void> => {
    if (!isFormDraftKind(form) || !sameOrigin(bound, session)) return;
    await discardFormDraft(db, session.user.shopId, session.user.personId, form);
  },
});
