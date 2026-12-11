"use server";

import { z } from "zod";
import type { DiveDaySession } from "@/db/accounts/auth";
import { discardFormDraft, recordFormDraft } from "@/features/platform/form-drafts";
import { defineAnswer } from "@/features/platform/server-action";
import { isFormDraftKind } from "@/lib/platform/form-drafts";

type DraftOrigin = Pick<DiveDaySession["user"], "shopId" | "personId" | "sessionId">;

function sameOrigin(origin: DraftOrigin, session: DiveDaySession): boolean {
  return (
    origin.shopId === session.user.shopId &&
    origin.personId === session.user.personId &&
    origin.sessionId === session.user.sessionId
  );
}

/**
 * The two moves of a form draft (ADR 20260906-before-you-ask, decision 3):
 * keep what was typed, and Start over. Both read the person and shop off the
 * session; a draft is never addressed by id from the client. The originating
 * identity is bound by the server-rendered form and compared with that live
 * session, so a queued old form cannot write or discard after account changes.
 * Bound values are only a precondition; they never authorize a database target.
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
