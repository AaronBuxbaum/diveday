import { z } from "zod";
import { type FormParse, parseForm, parseValue } from "@/features/platform/form-parse";
import { leave, type TokenLanding } from "@/features/platform/token-action";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

export type PublicLimit<Input> = {
  readonly bucket: string;
  readonly config: RateLimitConfig;
  readonly per: "address" | ((input: Input) => string);
};

type Limits<Input, Answer> =
  | {
      readonly limits: readonly [PublicLimit<Input>, ...PublicLimit<Input>[]];
      readonly limited: (request: PublicRequest) => Answer | Promise<Answer>;
    }
  | { readonly limits: "spent-by-auth-endpoint" | "nothing-to-guard"; readonly limited?: never };

export type PublicRequest = { readonly form: FormData };

export type RefusedInput = PublicRequest & {
  readonly fields: readonly string[];
  readonly messages: readonly string[];
};

type PublicSpec<Schema extends z.ZodType, Answer> = Limits<z.output<Schema>, Answer> & {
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

async function withinLimits<Input>(
  limits: "spent-by-auth-endpoint" | "nothing-to-guard" | readonly PublicLimit<Input>[],
  parsed: FormParse<Input>,
): Promise<boolean> {
  if (typeof limits === "string") return true;
  const address = await clientIp();
  const spent = await Promise.all(
    limits.map(async ({ bucket, config, per }) => {
      if (per === "address") return checkRateLimit(rateLimitKey(bucket, address), config);
      if (!parsed.ok) return { allowed: true };
      return checkRateLimit(rateLimitKey(bucket, per(parsed.data)), config);
    }),
  );
  return spent.every((limit) => limit.allowed);
}

async function answerPublic<Schema extends z.ZodType, Answer>(
  spec: PublicSpec<Schema, Answer>,
  parsed: FormParse<z.output<Schema>>,
  form: FormData,
): Promise<Answer> {
  if (!(await withinLimits(spec.limits, parsed)) && spec.limited) return spec.limited({ form });
  if (parsed.ok) return spec.run(parsed.data, { form });
  if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
  return spec.invalid({ form, fields: parsed.fields, messages: parsed.messages });
}

function parsePosted<Schema extends z.ZodType>(
  schema: Schema | undefined,
  form: FormData,
): FormParse<z.output<Schema>> {
  return parseForm(schema ?? z.object({}), form) as FormParse<z.output<Schema>>;
}

export function definePublicAction<Schema extends z.ZodType = NoInput>(
  spec: PublicSpec<Schema, TokenLanding>,
): PublicAction {
  return async (posted) => {
    const form = posted instanceof FormData ? posted : new FormData();
    return leave(await answerPublic(spec, parsePosted(spec.input, form), form));
  };
}

export function definePublicAnswer<
  Answer,
  Schema extends z.ZodType = NoInput,
  T extends Takes = "form",
>(
  spec: PublicSpec<Schema, Answer> & { readonly takes?: T },
): PublicAnswerAction<Answer, T, Schema> {
  const action = async (...args: unknown[]): Promise<Answer> => {
    const last = args.at(-1);
    const form = last instanceof FormData ? last : new FormData();
    const parsed =
      spec.takes === "args"
        ? (parseValue(spec.input ?? z.tuple([]), args) as FormParse<z.output<Schema>>)
        : parsePosted(spec.input, form);
    return answerPublic(spec, parsed, form);
  };
  return action as PublicAnswerAction<Answer, T, Schema>;
}
