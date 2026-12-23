import { z } from "zod";
import { type ActionLimits, withinLimits } from "@/features/platform/action-limits";
import { type FormParse, parseForm, parseValue } from "@/features/platform/form-parse";
import { leave, type TokenLanding } from "@/features/platform/token-action";

export type PublicRequest = { readonly form: FormData };

export type RefusedInput = PublicRequest & {
  readonly fields: readonly string[];
  readonly messages: readonly string[];
};

type PublicSpec<Schema extends z.ZodType, Answer> = ActionLimits<
  z.output<Schema>,
  PublicRequest,
  Answer
> & {
  readonly input?: Schema;
  readonly invalid?: (refused: RefusedInput) => Answer | Promise<Answer>;
  readonly run: (input: z.output<Schema>, request: PublicRequest) => Promise<Answer>;
};

type NoInput = z.ZodObject<Record<string, never>>;
type Takes = "form" | "state" | "args";

export type PublicAction = (formData?: FormData) => Promise<never>;

export type PublicAnswerAction<Answer, T extends Takes, Schema extends z.ZodType> = T extends "args"
  ? (...args: Extract<z.input<Schema>, unknown[]>) => Promise<Answer>
  : T extends "state"
    ? (previous: unknown, formData: FormData) => Promise<Answer>
    : (formData?: FormData) => Promise<Answer>;

async function answerPublic<Answer>(
  spec: PublicSpec<z.ZodType, Answer>,
  parsed: FormParse<unknown>,
  form: FormData,
): Promise<Answer> {
  const allowed = await withinLimits(spec.limits, parsed.ok ? { named: parsed.data } : null);
  if (!allowed && spec.limited) return spec.limited({ form });
  if (parsed.ok) return spec.run(parsed.data, { form });
  if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
  return spec.invalid({ form, fields: parsed.fields, messages: parsed.messages });
}

const noFields = z.object({});

export function definePublicAction<Schema extends z.ZodType = NoInput>(
  spec: PublicSpec<Schema, TokenLanding>,
): PublicAction;
export function definePublicAction(spec: PublicSpec<z.ZodType, TokenLanding>): PublicAction {
  return async (posted) => {
    const form = posted instanceof FormData ? posted : new FormData();
    return leave(await answerPublic(spec, parseForm(spec.input ?? noFields, form), form));
  };
}

export function definePublicAnswer<
  Answer,
  Schema extends z.ZodType = NoInput,
  T extends Takes = "form",
>(spec: PublicSpec<Schema, Answer> & { readonly takes: T }): PublicAnswerAction<Answer, T, Schema>;
export function definePublicAnswer<Answer>(
  spec: PublicSpec<z.ZodType, Answer> & { readonly takes: Takes },
): (...args: unknown[]) => Promise<Answer> {
  return async (...args) => {
    const last = args.at(-1);
    const form = last instanceof FormData ? last : new FormData();
    const parsed =
      spec.takes === "args"
        ? parseValue(spec.input ?? z.tuple([]), args)
        : parseForm(spec.input ?? noFields, form);
    return answerPublic(spec, parsed, form);
  };
}
