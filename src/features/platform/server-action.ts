import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { getDb } from "@/db/client";
import { shopByIdCached } from "@/db/shop-setup/shops";
import {
  requireStaffSession,
  type ShopSurfaceGate,
  type ShopSurfaceOptions,
} from "@/features/accounts/session";
import { parseForm, parseValue } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import {
  type KebabCode,
  type NoticeCodeOf,
  noticeCode,
  noticeUrl,
  shopPath,
} from "@/lib/platform/staff-notices";

/* -------------------------------------------------------------------------- *
 * One declared server action
 *
 * A staff mutation used to be assembled by hand in every `*-actions.ts` file:
 * read the session, ask one or two live permission gates through a per-area
 * preamble, read the form, then end every branch with `redirect(noticeUrl(…))` or `revalidateAndRedirect(…)`,
 * spelled once per branch. The preambles drifted (one action asked both
 * gates, its neighbour one), and the three ways out of an action —
 * `redirect`, `revalidateAndRedirect`, a returned value — were chosen per
 * line rather than per action.
 *
 * `defineAction` turns a declaration into the action:
 *
 * - `gate` — `"staff"` (any live staff member) or the live permission gates
 *   the action needs, each with the refusal it lands on. They are asked in
 *   order, against the database rather than the sign-in token, before the
 *   form is read.
 * - `input` — a zod schema over the posted form (`formFields`).
 * - `bound` — a zod schema over the one value a page binds into the action
 *   (`action.bind(null, { tripId, reportId })`). It arrives from the browser
 *   like the form does, so a value the schema refuses names nothing: a 404.
 * - `run(ctx, input, bound)` — the work, answering where the staffer lands and
 *   with which notice (`land(…)`). Every branch answers; none redirects itself.
 *
 * `defineAnswer` is the same pipeline for an action that answers in place
 * (`useActionState`, a tap that settles a card) instead of landing: `run`
 * returns the answer, `invalid` returns the answer for a refused form, and a
 * page it changed is named with `ctx.revalidate(…)`, marked stale only once
 * `run` has answered.
 *
 * The pipeline is then the only code in the action that reads the session,
 * calls a gate, revalidates or redirects. A notice code is spelled once, at
 * the `land(…)` that produces it, and its kebab spelling is a type: `land(page,
 * "rentals_saved")` does not compile. The codes an action can land with are
 * its type (`NoticeOf<typeof action>`), so the page's notice map can be typed
 * `NoticeMessages<NoticeOf<typeof saveRentalsAction>>` and a code with no
 * words is a compile error at the map.
 *
 * **Every refusal throws.** The gates and the landing go through
 * `revalidateAndRedirect`, which never returns, so nothing after a refusal
 * runs; the pipeline holds no `try`, and a caller may not wrap one around it
 * (`redirectInTry`, `scripts/lint-rules/redirectInTry.grit`).
 * -------------------------------------------------------------------------- */

/** The session `requireStaffSession` resolves. */
export type StaffSession = Awaited<ReturnType<typeof requireStaffSession>>;

/**
 * Where a refused gate lands, typed as `requireShopSurface`'s refusal is, or
 * with no notice at all: a switched-off feature's post lands on the page that
 * stands in for it, as its pages do, with nothing to explain.
 */
type ActionRefusal =
  | Extract<ShopSurfaceOptions, { allow: ShopSurfaceGate }>["refusal"]
  | { notice?: undefined; landing: (string | number)[] };

/**
 * A live permission gate and the refusal it lands on. A gate with nowhere to
 * send the staffer it refuses does not type-check, for the reason
 * `ShopSurfaceOptions` gives.
 */
export type ActionGate = { readonly allow: ShopSurfaceGate; readonly refusal: ActionRefusal };

/** What `run` is handed: who is asking, on which shop, and the connection to ask on. */
export type ActionContext = {
  readonly session: StaffSession;
  readonly db: AppDb;
  readonly shopId: string;
  readonly personId: string;
  readonly shopSlug: string;
  /** A path under this session's shop, every segment escaped (`shopPath`). */
  readonly path: (...segments: (string | number)[]) => string;
  /**
   * The session's shop row (its zone, its languages), read once. A session
   * whose shop row is gone is a 404, as `requireShopSurface` answers it.
   */
  readonly shop: () => Promise<ActionShop>;
  /**
   * The form as posted, for the reading no schema says: a repeated field whose
   * entries are each a JSON value, a marker a helper reads off the form. Every
   * other field comes through `input`.
   */
  readonly form: FormData;
  /** Marks a page stale once the action has answered (a thrown refusal marks nothing). */
  readonly revalidate: (path: string, type?: "layout" | "page") => void;
};

/** The shop row `ctx.shop()` reads. */
export type ActionShop = NonNullable<Awaited<ReturnType<typeof shopByIdCached>>>;

type NoticeExtra = Record<string, string | number | undefined>;

/**
 * Where an action sends the staffer, and what it says there. Built with
 * {@link land}; `path` may end in a `#fragment` (the section the notice is
 * about), and `also` names other pages whose data the write changed.
 */
export type Landing<Code extends string> = {
  readonly path: string;
  /** Absent: the page itself is the answer (a switched-off feature's post lands on its page). */
  readonly notice?: Code;
  readonly extra?: NoticeExtra;
  readonly also?: readonly string[];
};

/**
 * A domain reason (`not_found`) as the notice code it lands with (`not-found`),
 * typed so a page's map keyed by `NoticeOf` must word every reason the union holds.
 */
export function reasonNotice<Reason extends string>(reason: Reason): NoticeCodeOf<Reason> {
  return noticeCode(reason) as NoticeCodeOf<Reason>;
}

/** The landing `run` answers with. */
export function land<Code extends string>(
  path: string,
  notice: Code & KebabCode<Code>,
  options?: { extra?: NoticeExtra; also?: readonly string[] },
): Landing<Code>;
/** A landing with no notice: the page itself is the answer. */
export function land(
  path: string,
  notice?: undefined,
  options?: { also?: readonly string[] },
): Landing<never>;
export function land<Code extends string>(
  path: string,
  notice?: Code,
  options: { extra?: NoticeExtra; also?: readonly string[] } = {},
): Landing<Code> {
  return { path, notice, extra: options.extra, also: options.also };
}

declare const landsWith: unique symbol;

/** A declaration's `bound` schema, or none. */
type BoundSchema = z.ZodType | undefined;

/** What `run` is handed as the bound value: the schema's output, or nothing. */
type BoundValue<Bound extends BoundSchema> = Bound extends z.ZodType ? z.output<Bound> : undefined;

/**
 * The action a declaration builds: a form action that never returns, carrying
 * the codes it can land with as a type only. With `bound`, the page binds that
 * value first (`action.bind(null, value)`).
 */
export type DeclaredAction<
  Code extends string,
  Bound extends BoundSchema = undefined,
> = (Bound extends z.ZodType
  ? (bound: z.input<Bound>, formData?: FormData) => Promise<never>
  : (formData?: FormData) => Promise<never>) & {
  readonly [landsWith]?: Code;
};

/** The notice codes a declared action can land with, for its page's notice map. */
export type NoticeOf<Action> = Action extends { readonly [landsWith]?: infer Code }
  ? Exclude<Code, undefined>
  : never;

/** `"staff"`: any live staff member. Otherwise every gate, asked in order. */
export type ActionGates = "staff" | readonly [ActionGate, ...ActionGate[]];

export type GateOnBound<Bound extends BoundSchema> = (bound: BoundValue<Bound>) => ActionGate;

export type WeighingContext = { readonly allowed: () => Promise<boolean> };
export type AskingContext = WeighingContext & { readonly refuse: () => never };

type ContextFor<Asks, Weighs> = ActionContext &
  (Asks extends GateOnBound<never> ? AskingContext : unknown) &
  (Weighs extends GateOnBound<never> ? WeighingContext : unknown);

export type Declaration = {
  readonly gate: unknown;
  readonly asks: unknown;
  readonly weighs: unknown;
};

const DECLARATIONS = new WeakMap<object, Declaration>();

export function declarationOf(action: object): Declaration | undefined {
  return DECLARATIONS.get(action);
}

function declare<Action extends object>(
  action: Action,
  spec: { gate: unknown; asks?: unknown; weighs?: unknown },
): Action {
  DECLARATIONS.set(action, { gate: spec.gate, asks: spec.asks, weighs: spec.weighs });
  return action;
}

type PipelineSpec<
  Schema extends z.ZodType,
  Bound extends BoundSchema,
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
> = {
  /**
   * The gates, or the gates as the bound value names them (a refusal that
   * lands back on the departure it was posted from). A gate that reads the
   * bound value is asked after it parses, so a bound value the schema refuses
   * is a 404 before any gate.
   */
  readonly gate: ActionGates | ((bound: BoundValue<Bound>) => ActionGates);
  /** The value the page binds in front of the form. Absent: the action binds none. */
  readonly bound?: Bound;
  /** The posted form, read through `formFields`. Absent: the action reads no field. */
  readonly input?: Schema;
  readonly asks?: Asks;
  readonly weighs?: Weighs;
};

export type ActionSpec<
  Schema extends z.ZodType,
  Code extends string,
  Bound extends BoundSchema = undefined,
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
> = PipelineSpec<Schema, Bound, Asks, Weighs> & {
  /**
   * Where a form the schema refuses lands. Absent, a refusal throws as
   * `readForm` does: the schema reads raw values (`formValue`, `text`) and
   * cannot refuse an honest form, so `run` narrows and lands on its own.
   * `refused` names the fields the schema refused, and carries the posted form
   * for a landing that depends on a field that did parse (the unit it was about).
   */
  readonly invalid?: (
    ctx: ActionContext,
    refused: InvalidForm,
    bound: BoundValue<Bound>,
  ) => Landing<Code>;
  readonly run: (
    ctx: ContextFor<Asks, Weighs>,
    input: z.infer<Schema>,
    bound: BoundValue<Bound>,
  ) => Promise<Landing<Code>>;
};

/** What `invalid` is told about a refused form. */
export type InvalidForm = { readonly fields: readonly string[]; readonly form: FormData };

const noFields = z.object({});

/**
 * The action a declaration describes. See the block comment above for the
 * pipeline; `server-action.test.ts` pins it.
 */
export function defineAction<
  Schema extends z.ZodType = typeof noFields,
  Code extends string = never,
  Bound extends BoundSchema = undefined,
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
>(spec: ActionSpec<Schema, Code, Bound, Asks, Weighs>): DeclaredAction<Code, Bound> {
  const action = async (...args: unknown[]): Promise<never> => {
    const { ctx, bound, form } = await openPipeline(spec, args, args[spec.bound ? 1 : 0]);
    const parsed = parseForm(spec.input ?? noFields, form);
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      return settle(ctx, spec.invalid(ctx, { fields: parsed.fields, form }, bound));
    }
    const run = spec.run as (...a: unknown[]) => Promise<Landing<Code>>;
    return settle(ctx, await run(ctx, parsed.data, bound));
  };
  return declare(action as DeclaredAction<Code, Bound>, spec);
}

/**
 * How an answering action is called. `"form"` (the default): a form action or
 * a plain call, the form optional. `"state"`: under `useActionState`, which
 * hands the previous answer before the form; the pipeline never reads it, so
 * it is typed `unknown` and a page may start the state at `null`.
 * `"args"`: a plain call carrying values rather than a form (an assist handed
 * the text to read, a search box's query); `input` is then a `z.tuple` over
 * the arguments after the bound value, and arguments it refuses are answered
 * by `invalid` as a refused form is.
 */
type Takes = "form" | "state" | "args";

/** The action `defineAnswer` builds. */
export type AnswerAction<
  Answer,
  Bound extends BoundSchema = undefined,
  T extends Takes = "form",
  Schema extends z.ZodType = typeof noFields,
> = T extends "args"
  ? Bound extends z.ZodType
    ? (bound: z.input<Bound>, ...args: Extract<z.input<Schema>, unknown[]>) => Promise<Answer>
    : (...args: Extract<z.input<Schema>, unknown[]>) => Promise<Answer>
  : T extends "state"
    ? Bound extends z.ZodType
      ? (bound: z.input<Bound>, previous: unknown, formData: FormData) => Promise<Answer>
      : (previous: unknown, formData: FormData) => Promise<Answer>
    : Bound extends z.ZodType
      ? (bound: z.input<Bound>, formData?: FormData) => Promise<Answer>
      : (formData?: FormData) => Promise<Answer>;

export type AnswerSpec<
  Schema extends z.ZodType,
  Answer,
  Bound extends BoundSchema = undefined,
  T extends Takes = "form",
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
> = PipelineSpec<Schema, Bound, Asks, Weighs> & {
  readonly takes?: T;
  /** The answer for a form the schema refuses. Absent, a refusal throws as `readForm` does. */
  readonly invalid?: (ctx: ActionContext, refused: InvalidForm, bound: BoundValue<Bound>) => Answer;
  readonly run: (
    ctx: ContextFor<Asks, Weighs>,
    input: z.infer<Schema>,
    bound: BoundValue<Bound>,
  ) => Promise<Answer>;
};

/**
 * An action that answers in place rather than landing: the same session,
 * gates, bound value and form as {@link defineAction}, with `run` returning
 * what the control shows. A refusal from the session or a gate still throws.
 */
export function defineAnswer<
  Answer,
  Schema extends z.ZodType = typeof noFields,
  Bound extends BoundSchema = undefined,
  T extends Takes = "form",
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
>(
  spec: AnswerSpec<Schema, Answer, Bound, T, Asks, Weighs>,
): AnswerAction<Answer, Bound, T, Schema> {
  const action = async (...args: unknown[]): Promise<Answer> => {
    const last = args.at(-1);
    const { ctx, bound, form } = await openPipeline(
      spec,
      args,
      last instanceof FormData ? last : undefined,
    );
    const parsed =
      spec.takes === "args"
        ? parseValue(spec.input ?? z.tuple([]), args.slice(spec.bound ? 1 : 0))
        : parseForm(spec.input ?? noFields, form);
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      const answer = spec.invalid(ctx, { fields: parsed.fields, form }, bound);
      flush(ctx);
      return answer;
    }
    const run = spec.run as (...a: unknown[]) => Promise<Answer>;
    const answer = await run(ctx, parsed.data, bound);
    flush(ctx);
    return answer;
  };
  return declare(action as AnswerAction<Answer, Bound, T, Schema>, spec);
}

type Pipeline<Bound extends BoundSchema> = {
  ctx: OpenContext;
  bound: BoundValue<Bound>;
  form: FormData;
};

/** Session, gates, then the bound value: a bound value the schema refuses names nothing. */
async function openPipeline<Bound extends BoundSchema>(
  spec: PipelineSpec<
    z.ZodType,
    Bound,
    GateOnBound<Bound> | undefined,
    GateOnBound<Bound> | undefined
  >,
  args: unknown[],
  posted: unknown,
): Promise<Pipeline<Bound>> {
  const readBound = (): unknown => {
    if (!spec.bound) return undefined;
    const read = spec.bound.safeParse(args[0]);
    if (!read.success) notFound();
    return read.data;
  };
  let opened: OpenContext;
  let bound: unknown;
  if (typeof spec.gate === "function") {
    const session = await requireStaffSession();
    bound = readBound();
    opened = await openContext(spec.gate(bound as BoundValue<Bound>), session);
  } else {
    opened = await openContext(spec.gate);
    bound = readBound();
  }
  const form = posted instanceof FormData ? posted : new FormData();
  const asked = spec.asks?.(bound as BoundValue<Bound>);
  const weighed = asked ?? spec.weighs?.(bound as BoundValue<Bound>);
  const asking = {
    ...(weighed && {
      allowed: () => weighed.allow(opened.db, opened.shopId, opened.personId),
    }),
    ...(asked && { refuse: () => opened.refuseOn(asked) }),
  };
  return { ctx: { ...opened, ...asking, form }, bound: bound as BoundValue<Bound>, form };
}

/**
 * The session, the connection and the gates, resolved — the first half of the
 * pipeline, for the few actions that answer inline rather than by landing (an
 * in-place picker returning `{ ok: true }`). Every refusal throws, as in
 * `defineAction`.
 */
export async function actionContext(gate: ActionGates): Promise<ActionContext> {
  return openContext(gate);
}

type Stale = [path: string, type?: "layout" | "page"];
type OpenContext = ActionContext & {
  readonly stale: Stale[];
  readonly refuseOn: (gate: ActionGate) => never;
};

async function openContext(gate: ActionGates, signedIn?: StaffSession): Promise<OpenContext> {
  const session = signedIn ?? (await requireStaffSession());
  const db = await getDb();
  const { shopId, personId, shopSlug } = session.user;
  const path = (...segments: (string | number)[]) => shopPath(shopSlug, ...segments);
  const refuseOn = ({ refusal }: ActionGate): never => {
    const to = path(...(refusal.landing ?? []));
    return revalidateAndRedirect(
      to,
      refusal.notice === undefined ? to : noticeUrl(to, refusal.notice),
    );
  };
  if (gate !== "staff") {
    for (const each of gate) if (!(await each.allow(db, shopId, personId))) refuseOn(each);
  }
  const shop = async (): Promise<ActionShop> => {
    const row = await shopByIdCached(db, shopId);
    if (!row) notFound();
    return row;
  };
  const stale: Stale[] = [];
  const revalidate = (page: string, type?: "layout" | "page") => {
    stale.push(type ? [page, type] : [page]);
  };
  return {
    session,
    db,
    shopId,
    personId,
    shopSlug,
    path,
    refuseOn,
    shop,
    form: new FormData(),
    revalidate,
    stale,
  };
}

function flush(ctx: OpenContext): void {
  for (const [page, type] of ctx.stale.splice(0)) {
    if (type) revalidatePath(page, type);
    else revalidatePath(page);
  }
}

function settle<Code extends string>(ctx: OpenContext, landing: Landing<Code>): never {
  flush(ctx);
  return arrive(landing);
}

/**
 * The one way out of a declared action: revalidate what changed, then land.
 * Exported for an inline-answer action's refusal (`saveAddressAction`), which
 * has no `run` to return it from.
 */
export function arrive<Code extends string>(landing: Landing<Code>): never {
  for (const path of landing.also ?? []) revalidatePath(path);
  const notice: string | undefined = landing.notice;
  const to = notice === undefined ? landing.path : noticeUrl(landing.path, notice, landing.extra);
  // A hand-off off-site (a checkout, a provider's consent screen) has no page
  // of ours to mark stale.
  if (/^https?:\/\//.test(landing.path)) redirect(to);
  revalidateAndRedirect(pathOnly(landing.path), to);
}

/** `revalidatePath` keys on the pathname: no query, no fragment. */
function pathOnly(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}
