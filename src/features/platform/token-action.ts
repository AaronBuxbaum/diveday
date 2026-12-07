import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { type FormParse, parseForm } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { checkRateLimit, type RateLimitConfig, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

/* ----------------------------------------------------------------------------
 * **Declared actions for the pages a bearer opens without a staff session**:
 * a diver's readiness, waiver, recap or group link (`src/app/(token)/**`) and
 * a shop's public diver pages (`src/app/s/**`).
 *
 * The staff pipeline (`server-action.ts`) starts from the session. These start
 * from the value the page binds — the token in the link, or the shop and
 * departure a public page names — and a **door** that opens it: verifies the
 * token, throttles the caller, reads the booking it belongs to. A door that
 * refuses lands the bearer where that page says why (`?error=rate`, the plain
 * "link unavailable"), so every action behind one door refuses identically.
 *
 * - `door` — the bound value's schema and how it opens. A bound value the
 *   schema refuses names nothing: the door's `unnamed` landing, or a 404. A
 *   `z.tuple` binds several values, each its own argument (a link's token and
 *   the release the page drew), and the door opens them as one.
 * - `input` — a zod schema over the posted form (`formFields`).
 * - `run(opened, input, request)` — the work, answering with where the bearer
 *   lands (`go(…)`). Every branch answers; none redirects itself.
 *
 * `defineTokenAnswer` is the same pipeline for an action that answers in place
 * (an autosave, a `useActionState` form). A closed door still lands, unless
 * the spec says what it answers instead (`closed`).
 *
 * A landing names the pages it revalidates rather than revalidating the one it
 * lands on: a refusal changes nothing and revalidates nothing, and a checkout
 * hand-off lands off-site.
 * -------------------------------------------------------------------------- */

/** Where a token action sends the bearer, and which pages its write changed. */
export type TokenLanding = { readonly to: string; readonly revalidate: readonly string[] };

/** A landing: `to`, after marking `revalidate` stale. */
export function go(to: string, options: { revalidate?: readonly string[] } = {}): TokenLanding {
  return { to, revalidate: options.revalidate ?? [] };
}

/** Lands from a helper deep inside `run` (a refusal several calls down). Never returns. */
export function leave(landing: TokenLanding): never {
  const [first, ...rest] = landing.revalidate;
  for (const path of rest) revalidatePath(path);
  if (first !== undefined) revalidateAndRedirect(first, landing.to);
  redirect(landing.to);
}

/** What a door answers: the opened context, or where it sends a bearer it will not let in. */
export type DoorOpening<Opened> =
  | { readonly ok: true; readonly opened: Opened }
  | { readonly ok: false; readonly landing: TokenLanding };

/**
 * The bearer's way in, shared by every action on one kind of link: the bound
 * value's schema and how a value it accepts opens.
 */
export type TokenDoor<Bound extends z.ZodType, Opened> = {
  readonly bound: Bound;
  readonly open: (bound: z.output<Bound>) => Promise<DoorOpening<Opened>>;
  /** Where a bound value the schema refuses lands. Absent: a 404. */
  readonly unnamed?: (raw: unknown) => TokenLanding;
};

/**
 * The door of a page that verifies nothing before the action runs (a shop's
 * public page, a link whose writers take the token themselves): every value
 * the schema accepts opens as itself, and the action's own lookup decides
 * what it names.
 */
export function publicDoor<Bound extends z.ZodType>(
  bound: Bound,
): TokenDoor<Bound, z.output<Bound>> {
  return { bound, open: async (value) => ({ ok: true, opened: value }) };
}

/** {@link publicDoor} over a link's token (an unsubscribe, an email confirmation). */
export const linkDoor: TokenDoor<z.ZodString, string> = publicDoor(z.string());

/**
 * {@link linkDoor} with a per-address budget: an address over it lands where
 * the link's page says so (`refused`), before the token is looked up.
 */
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

/** What `run` is told besides the opened door: the bound value as parsed, and the form as posted. */
export type TokenRequest<Bound extends z.ZodType> = {
  readonly bound: z.output<Bound>;
  readonly form: FormData;
};

type TokenSpec<Bound extends z.ZodType, Opened, Schema extends z.ZodType, Answer> = {
  readonly door: TokenDoor<Bound, Opened>;
  readonly input?: Schema;
  /** The answer for a form the schema refuses. Absent, a refusal throws as `readForm` does. */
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

/** The bound values as the action is called with them: one argument, or a tuple's each. */
type BoundArgs<Bound extends z.ZodType> = Bound extends z.ZodTuple
  ? Extract<z.input<Bound>, unknown[]>
  : [bound: z.input<Bound>];

/** A token action: called with the bound value, then the form. */
export type TokenAction<Bound extends z.ZodType> = (
  ...args: [...BoundArgs<Bound>, formData?: FormData]
) => Promise<never>;

/**
 * How an answering token action is called. `"form"`: the bound value, then the
 * form. `"state"`: under `useActionState`, the previous answer between them;
 * the pipeline never reads it.
 */
type Takes = "form" | "state";

export type TokenAnswerAction<Answer, Bound extends z.ZodType, T extends Takes> = T extends "state"
  ? (...args: [...BoundArgs<Bound>, previous: unknown, formData: FormData]) => Promise<Answer>
  : (...args: [...BoundArgs<Bound>, formData?: FormData]) => Promise<Answer>;

type Opening<Bound extends z.ZodType, Opened> =
  | { ok: true; opened: Opened; request: TokenRequest<Bound>; parsed: FormParse<unknown> }
  | { ok: false; landing: TokenLanding };

async function openDoor<Bound extends z.ZodType, Opened>(
  spec: TokenSpec<Bound, Opened, z.ZodType, unknown>,
  args: unknown[],
): Promise<Opening<Bound, Opened>> {
  const bound = spec.door.bound;
  const raw = bound instanceof z.ZodTuple ? args.slice(0, bound.def.items.length) : args[0];
  const read = bound.safeParse(raw);
  if (!read.success) {
    if (!spec.door.unnamed) notFound();
    return { ok: false, landing: spec.door.unnamed(raw) };
  }
  const opening = await spec.door.open(read.data);
  if (!opening.ok) return opening;
  const last = args.at(-1);
  const form = last instanceof FormData ? last : new FormData();
  const parsed = spec.input ? parseForm(spec.input, form) : { ok: true as const, data: {} };
  return { ok: true, opened: opening.opened, request: { bound: read.data, form }, parsed };
}

/** A token action that lands the bearer. See the block comment above. */
export function defineTokenAction<
  Bound extends z.ZodType,
  Opened,
  Schema extends z.ZodType = z.ZodObject<Record<string, never>>,
>(spec: TokenSpec<Bound, Opened, Schema, TokenLanding>): TokenAction<Bound> {
  const action = async (...args: unknown[]): Promise<never> => {
    const opening = await openDoor(spec as TokenSpec<Bound, Opened, z.ZodType, unknown>, args);
    if (!opening.ok) return leave(opening.landing);
    const { opened, request, parsed } = opening;
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      return leave(spec.invalid(opened, parsed.fields, request));
    }
    return leave(await spec.run(opened, parsed.data as z.output<Schema>, request));
  };
  return action as TokenAction<Bound>;
}

/** A token action that answers in place. A closed door lands, unless `closed` answers it. */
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
  },
): TokenAnswerAction<Answer, Bound, T> {
  const action = async (...args: unknown[]): Promise<Answer> => {
    const opening = await openDoor(spec as TokenSpec<Bound, Opened, z.ZodType, unknown>, args);
    if (!opening.ok) return spec.closed ? spec.closed(opening.landing) : leave(opening.landing);
    const { opened, request, parsed } = opening;
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      return spec.invalid(opened, parsed.fields, request);
    }
    return spec.run(opened, parsed.data as z.output<Schema>, request);
  };
  return action as TokenAnswerAction<Answer, Bound, T>;
}
