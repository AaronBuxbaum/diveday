"use server";

import { z } from "zod";
import { requireActiveStaffId } from "@/db/accounts/authz";
import { draftReplyToMessage } from "@/features/ai/inbox-assists";
import { defineAnswer } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";

/** Draft only: no booking, saved request or message is created. */
export const draftInboxResponseAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string()]),
  invalid: () => null,
  run: async ({ db, shopId, personId }, [rawMessageId]): Promise<string | null> => {
    const messageId = uuidParam(rawMessageId);
    if (!messageId) return null;
    if (!(await requireActiveStaffId(db, shopId, personId))) return null;
    return draftReplyToMessage(db, { shopId, messageId });
  },
});
