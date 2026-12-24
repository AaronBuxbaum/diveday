import { z } from "zod";
import { wordOf } from "@/lib/platform/word-shape";
import type {
  DraftShopAnswers,
  ShopAnswer,
  ShopQuestion,
  ShopQuestionKind,
} from "@/lib/waivers/waiver-questions";

const question = z.object({
  id: z.string(),
  kind: wordOf<ShopQuestionKind>(),
  prompt: z.string(),
  required: z.boolean(),
  options: z.array(z.string()).optional(),
});
const answer = z.union([z.string(), z.boolean(), z.number()]);

export const shopQuestions: z.ZodType<ShopQuestion[], ShopQuestion[]> = z.array(question);
export const shopAnswers: z.ZodType<ShopAnswer[], ShopAnswer[]> = z.array(
  question.extend({ answer: answer.nullable() }),
);
export const draftShopAnswers: z.ZodType<DraftShopAnswers, DraftShopAnswers> = z.record(
  z.string(),
  answer,
);
