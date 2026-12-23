import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { answerOrRecord } from "@/features/platform/action-failure";
import { type ActionLimits, withinLimits } from "@/features/platform/action-limits";
import { type FormParse, parseForm } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

/**
 * Declared actions for bearer pages without a staff session: `src/app/(token)/**` and `src/app/s/**`.
 * - `door`: the bound value's schema and how it opens (verify the token, throttle, read the booking). A refused value is the door's `unnamed` landing or a 404; a `z.tuple` binds several values.
 * - `input`: a zod schema over the form (`formFields`).
 * - `run(opened, input, request)`: answers with `go(…)`; nothing redirects itself.
 * `defineTokenAnswer` answers in place; a closed door still lands unless `closed` says otherwise. A landing names what it revalidates, so a refusal revalidates nothing.
 */

export type TokenLanding = { readonly to: string; readonly revalidate: readonly string[] };

export function go(to: string, options: { revalidate?: readonly string[] } = {}): TokenLanding {
  return { to, revalidate: options.revalidate ?? [] };
}

/** From a helper deep inside `run`. Never returns. */
export function leave(landing: TokenLanding): never {
  const [first, ...rest] = landing.revalidate;
  for (const path of rest) revalidatePath(path);
  if (first !== undefined) revalidateAndRedirect(first, landing.to);
  redirect(landing.to);
}

export type DoorOpening<Opened> =
  | { readonly ok: true; readonly opened: Opened }
  | { readonly ok: false; readonly landing: TokenLanding };

export type TokenDoor<Bound extends z.ZodType, Opened> = {
  readonly bound: Bound;
  readonly open: (bound: z.output<Bound>) => Promise<DoorOpening<Opened>>;
  /** Absent: a 404. */
  readonly unnamed?: (raw: unknown) => TokenLanding;
};

type ActionDoor<Bound extends z.ZodType, Opened, Answer> = Omit<
  TokenDoor<Bound, Opened>,
  "open"
> & {
  readonly open: (
    bound: z.output<Bound>,
    form: FormData,
  ) => Promise<DoorOpening<Opened> | { readonly ok: false; readonly answer: Answer }>;
};

/** For a page that verifies nothing first: it names its limits and spends them, and the action's own lookup decides what the value names. */
export function publicDoor<Bound extends z.ZodType, Answer = never>(
  bound: Bound,
  {
    unnamed,
    ...spec
  }: ActionLimits<TokenRequest<Bound>, TokenRequest<Bound>, Answer> & {
    readonly unnamed?: () => TokenLanding;
  },
): ActionDoor<Bound, z.output<Bound>, Answer> {
  return {
    bound,
    unnamed,
    open: async (value, form) => {
      const request = { bound: value, form };
      const allowed = await withinLimits(spec.limits, { named: request });
      if (!allowed && spec.limited) return { ok: false, answer: await spec.limited(request) };
      return { ok: true, opened: value };
    },
  };
}

export const linkDoor: TokenDoor<z.ZodString, string> = {
  bound: z.string(),
  open: async (token) => ({ ok: true, opened: token }),
};

/** An address over budget lands on `refused` before the token is looked up. */
export function throttledLinkDoor(
  bucket: string,
  limit: RateLimitConfig,
  refused: (token: string) => string,
): TokenDoor<z.ZodString, string> {
  return {
    bound: z.string(),
    open: async (token) => {
      const ip = await clientIp();
      if (!(await checkRateLimit(rateLimitKey(bucket, ip), limit)).allowed) {
        return { ok: false, landing: go(refused(token)) };
      }
      return { ok: true, opened: token };
    },
  };
}

type TokenRequest<Bound extends z.ZodType> = {
  readonly bound: z.output<Bound>;
  readonly form: FormData;
};

type TokenSpec<Bound extends z.ZodType, Opened, Schema extends z.ZodType, Answer> = {
  readonly door: ActionDoor<Bound, Opened, NoInfer<Answer>>;
  readonly input?: Schema;
  /** Absent, a refusal throws as `readForm` does. */
  readonly invalid?: (
    opened: Opened,
    refused: readonly string[],
    request: TokenRequest<Bound>,
  ) => Answer;
  readonly run: (
    opened: Opened,
    input: z.output<Schema>,
    request: TokenRequest<Bound>,
  ) => Promise<Answer>;
};

type BoundArgs<Bound extends z.ZodType> = Bound extends z.ZodTuple
  ? Extract<z.input<Bound>, unknown[]>
  : [bound: z.input<Bound>];

export type TokenAction<Bound extends z.ZodType> = (
  ...args: [...BoundArgs<Bound>, formData?: FormData]
) => Promise<never>;

/** `"state"`: under `useActionState`; the previous answer is never read. */
type Takes = "form" | "state";

export type TokenAnswerAction<Answer, Bound extends z.ZodType, T extends Takes> = T extends "state"
  ? (...args: [...BoundArgs<Bound>, previous: unknown, formData: FormData]) => Promise<Answer>
  : (...args: [...BoundArgs<Bound>, formData?: FormData]) => Promise<Answer>;

type Opening<Bound extends z.ZodType, Opened, Answer> =
  | { ok: true; opened: Opened; request: TokenRequest<Bound>; parsed: FormParse<unknown> }
  | { ok: false; landing: TokenLanding }
  | { ok: false; answer: Answer };

async function openDoor<Bound extends z.ZodType, Opened, Schema extends z.ZodType, Answer>(
  spec: TokenSpec<Bound, Opened, Schema, Answer>,
  args: unknown[],
): Promise<Opening<Bound, Opened, Answer>> {
  const bound = spec.door.bound;
  const raw = bound instanceof z.ZodTuple ? args.slice(0, bound.def.items.length) : args[0];
  const read = bound.safeParse(raw);
  if (!read.success) {
    if (!spec.door.unnamed) notFound();
    return { ok: false, landing: spec.door.unnamed(raw) };
  }
  const last = args.at(-1);
  const form = last instanceof FormData ? last : new FormData();
  const opening = await spec.door.open(read.data, form);
  if (!opening.ok) return opening;
  const parsed = spec.input ? parseForm(spec.input, form) : { ok: true as const, data: {} };
  return { ok: true, opened: opening.opened, request: { bound: read.data, form }, parsed };
}

export function defineTokenAction<
  Bound extends z.ZodType,
  Opened,
  Schema extends z.ZodType = z.ZodObject<Record<string, never>>,
>(spec: TokenSpec<Bound, Opened, Schema, TokenLanding>): TokenAction<Bound>;
export function defineTokenAction<Bound extends z.ZodType, Opened>(
  spec: TokenSpec<Bound, Opened, z.ZodType, TokenLanding>,
): (...args: unknown[]) => Promise<never> {
  return async (...args: unknown[]): Promise<never> => {
    const opening = await openDoor(spec, args);
    if (!opening.ok) return leave("answer" in opening ? opening.answer : opening.landing);
    const { opened, request, parsed } = opening;
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      return leave(spec.invalid(opened, parsed.fields, request));
    }
    return leave(await spec.run(opened, parsed.data, request));
  };
}

export function defineTokenAnswer<
  Answer,
  Bound extends z.ZodType,
  Opened,
  Schema extends z.ZodType = z.ZodObject<Record<string, never>>,
  T extends Takes = "form",
>(
  spec: TokenSpec<Bound, Opened, Schema, Answer> & {
    readonly takes?: T;
    readonly closed?: (landing: TokenLanding) => Answer;
    readonly failed?: { readonly action: string; readonly answer: () => Answer };
  },
): TokenAnswerAction<Answer, Bound, T>;
export function defineTokenAnswer<Answer, Bound extends z.ZodType, Opened>(
  spec: TokenSpec<Bound, Opened, z.ZodType, Answer> & {
    readonly takes?: Takes;
    readonly closed?: (landing: TokenLanding) => Answer;
    readonly failed?: { readonly action: string; readonly answer: () => Answer };
  },
): (...args: unknown[]) => Promise<Answer> {
  return async (...args: unknown[]): Promise<Answer> => {
    const opening = await openDoor(spec, args);
    if (!opening.ok) {
      if ("answer" in opening) return opening.answer;
      return spec.closed ? spec.closed(opening.landing) : leave(opening.landing);
    }
    const { opened, request, parsed } = opening;
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      return spec.invalid(opened, parsed.fields, request);
    }
    const work = () => spec.run(opened, parsed.data, request);
    return spec.failed ? answerOrRecord(spec.failed.action, work, spec.failed.answer) : work();
  };
}
