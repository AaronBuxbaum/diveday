"use server";

import { z } from "zod";
import { draftReplyToMessage } from "@/features/ai/inbox-assists";
import { defineAnswer } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";
import { inboxStaffGate } from "./inbox-gates";

/** Draft only: no booking, saved request or message is created. */
export const draftInboxResponseAction = defineAnswer({
  gate: "staff",
  weighs: inboxStaffGate,
  takes: "args",
  input: z.tuple([z.string()]),
  invalid: () => null,
  run: async ({ db, shopId, allowed }, [rawMessageId]): Promise<string | null> => {
    const messageId = uuidParam(rawMessageId);
    if (!messageId) return null;
    if (!(await allowed())) return null;
    return draftReplyToMessage(db, { shopId, messageId });
  },
});
