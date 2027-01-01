import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { getDb } from "@/db/client";
import { shopByIdCached } from "@/db/shop-setup/shops";
import { passesGate } from "@/features/accounts/person-gate";
import {
  requireStaffSession,
  type ShopSurfaceGate,
  type ShopSurfaceOptions,
} from "@/features/accounts/session";
import { answerOrRecord, type FailureOptions } from "@/features/platform/action-failure";
import { parseForm, parseValue } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import {
  type KebabCode,
  type NoticeCodeOf,
  noticeCode,
  noticeUrl,
  shopPath,
} from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * One declared server action. `defineAction` builds it from:
 * - `gate`: `"staff"` or live permission gates, asked in order against the database before the form is read.
 * - `input`: a zod schema over the posted form (`formFields`).
 * - `bound`: a zod schema over the value a page binds in; it comes from the browser, so a refusal is a 404.
 * - `run(ctx, input, bound)`: the work, answering with `land(…)`; nothing redirects itself.
 * `defineAnswer` is the same pipeline for an in-place answer; `ctx.revalidate(…)` marks pages stale after `run` answers.
 * Notice codes are types (`NoticeOf<typeof action>`), so a code with no words fails to compile at the page's map.
 * Every refusal throws through `revalidateAndRedirect`; never wrap the pipeline in `try` (`scripts/lint-rules/redirectInTry.grit`).
 */

export type StaffSession = Awaited<ReturnType<typeof requireStaffSession>>;

/** Or no notice: a switched-off feature's post lands on its stand-in page. */
type ActionRefusal =
  | Extract<ShopSurfaceOptions, { allow: ShopSurfaceGate }>["refusal"]
  | { notice?: undefined; landing: (string | number)[] };

/** A gate with nowhere to send the refused staffer does not type-check (`ShopSurfaceOptions`). */
export type ActionGate = { readonly allow: ShopSurfaceGate; readonly refusal: ActionRefusal };

export type ActionContext = {
  readonly session: StaffSession;
  readonly db: AppDb;
  readonly shopId: string;
  readonly personId: string;
  readonly shopSlug: string;
  readonly path: (...segments: (string | number)[]) => string;
  /** Read once; a missing shop row is a 404. */
  readonly shop: () => Promise<ActionShop>;
  /** For readings no schema says; every other field comes through `input`. */
  readonly form: FormData;
  /** A thrown refusal marks nothing. */
  readonly revalidate: (path: string, type?: "layout" | "page") => void;
};

export type ActionShop = NonNullable<Awaited<ReturnType<typeof shopByIdCached>>>;

type NoticeExtra = Record<string, string | number | undefined>;

/** `path` may end in a `#fragment`; `also` names other changed pages. */
export type Landing<Code extends string> = {
  readonly path: string;
  readonly notice?: Code;
  readonly extra?: NoticeExtra;
  readonly also?: readonly string[];
};

/** Typed so a page's map keyed by `NoticeOf` must word every reason. */
export function reasonNotice<Reason extends string>(reason: Reason): NoticeCodeOf<Reason>;
export function reasonNotice(reason: string): string {
  return noticeCode(reason);
}

export function land<Code extends string>(
  path: string,
  notice: Code & KebabCode<Code>,
  options?: { extra?: NoticeExtra; also?: readonly string[] },
): Landing<Code>;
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

type BoundSchema = z.ZodType | undefined;

type BoundValue<Bound extends BoundSchema> = Bound extends z.ZodType ? z.output<Bound> : undefined;

/** Never returns; carries its landing codes as a type only. */
export type DeclaredAction<
  Code extends string,
  Bound extends BoundSchema = undefined,
> = (Bound extends z.ZodType
  ? (bound: z.input<Bound>, formData?: FormData) => Promise<never>
  : (formData?: FormData) => Promise<never>) & {
  readonly [landsWith]?: Code;
};

export type NoticeOf<Action> = Action extends { readonly [landsWith]?: infer Code }
  ? Exclude<Code, undefined>
  : never;

export type ActionGates = "staff" | readonly [ActionGate, ...ActionGate[]];

export type GateOnBound<Bound extends BoundSchema> = (bound: BoundValue<Bound>) => ActionGate;

export type WeighingContext = { readonly allowed: () => Promise<boolean> };
export type AskingContext = WeighingContext & {
  readonly refuse: (at?: string, extra?: NoticeExtra) => never;
};

export type NamedGates = Readonly<Record<string, ActionGate>>;
export type NamedWeighing<Name extends string = string> = {
  readonly allows: (name: Name) => Promise<boolean>;
};

type ContextFor<Asks, Weighs, Each> = ActionContext &
  (Asks extends GateOnBound<never> ? AskingContext : unknown) &
  (Weighs extends GateOnBound<never> ? WeighingContext : unknown) &
  (Each extends NamedGates ? NamedWeighing<keyof Each & string> : unknown);

type GateOnAny = (bound: unknown) => ActionGate;

export type Declaration = {
  readonly gate: ActionGates | ((bound: unknown) => ActionGates);
  readonly asks: GateOnAny | undefined;
  readonly weighs: GateOnAny | undefined;
  readonly weighsEach: NamedGates | undefined;
};

const DECLARATIONS = new WeakMap<object, Declaration>();

export function declarationOf(action: object): Declaration | undefined {
  return DECLARATIONS.get(action);
}

function declare<Action extends object>(
  action: Action,
  spec: Pick<Declaration, "gate"> & Partial<Declaration>,
): Action {
  const { gate, asks, weighs, weighsEach } = spec;
  DECLARATIONS.set(action, { gate, asks, weighs, weighsEach });
  return action;
}

type PipelineSpec<
  Schema extends z.ZodType,
  Bound extends BoundSchema,
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
  Each extends NamedGates | undefined = undefined,
> = {
  /** A gate reading the bound value is asked after it parses, so a refused bound value is a 404 first. */
  readonly gate: ActionGates | ((bound: BoundValue<Bound>) => ActionGates);
  readonly bound?: Bound;
  readonly input?: Schema;
  readonly asks?: Asks;
  readonly weighs?: Weighs;
  readonly weighsEach?: Each;
};

export type ActionSpec<
  Schema extends z.ZodType,
  Code extends string,
  Bound extends BoundSchema = undefined,
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
  Each extends NamedGates | undefined = undefined,
> = PipelineSpec<Schema, Bound, Asks, Weighs, Each> & {
  /** Absent, a refusal throws as `readForm` does. `refused` names the fields and carries the posted form. */
  readonly invalid?: (
    ctx: ActionContext,
    refused: InvalidForm,
    bound: BoundValue<Bound>,
  ) => Landing<Code>;
  readonly run: (
    ctx: ContextFor<Asks, Weighs, Each>,
    input: z.infer<Schema>,
    bound: BoundValue<Bound>,
  ) => Promise<Landing<Code>>;
};

export type InvalidForm = { readonly fields: readonly string[]; readonly form: FormData };

const noFields = z.object({});

type RunOn<Context, Answer> = (ctx: Context, input: unknown, bound: unknown) => Promise<Answer>;

type OpenRun = ActionContext & NamedWeighing;

type OpenSpec<Answer> = {
  readonly gate: ActionGates | ((bound: unknown) => ActionGates);
  readonly bound?: z.ZodType;
  readonly input?: z.ZodType;
  readonly weighsEach?: NamedGates;
} & (
  | { readonly asks: GateOnAny; readonly run: RunOn<OpenRun & AskingContext, Answer> }
  | {
      readonly asks?: undefined;
      readonly weighs: GateOnAny;
      readonly run: RunOn<OpenRun & WeighingContext, Answer>;
    }
  | {
      readonly asks?: undefined;
      readonly weighs?: undefined;
      readonly run: RunOn<OpenRun, Answer>;
    }
);

type Invalid<Answer> = (ctx: ActionContext, refused: InvalidForm, bound: unknown) => Answer;

/** See the block comment above; `server-action.test.ts` pins it. */
export function defineAction<
  Schema extends z.ZodType = typeof noFields,
  Code extends string = never,
  Bound extends BoundSchema = undefined,
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
  Each extends NamedGates | undefined = undefined,
>(spec: ActionSpec<Schema, Code, Bound, Asks, Weighs, Each>): DeclaredAction<Code, Bound>;
export function defineAction(
  spec: OpenSpec<Landing<string>> & { readonly invalid?: Invalid<Landing<string>> },
): (...args: unknown[]) => Promise<never> {
  const action = async (...args: unknown[]): Promise<never> => {
    const { ctx, bound, form, run } = await openPipeline(spec, args, args[spec.bound ? 1 : 0]);
    const parsed = parseForm(spec.input ?? noFields, form);
    if (!parsed.ok) {
      if (!spec.invalid) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
      return settle(ctx, spec.invalid(ctx, { fields: parsed.fields, form }, bound));
    }
    return settle(ctx, await run(parsed.data));
  };
  return declare(action, spec);
}

/** `"form"`: a form action or plain call. `"state"`: under `useActionState`, previous answer typed `unknown`. `"args"`: values, not a form; `input` is a `z.tuple`, refused by `invalid`. */
type Takes = "form" | "state" | "args";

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
  Each extends NamedGates | undefined = undefined,
> = PipelineSpec<Schema, Bound, Asks, Weighs, Each> & {
  readonly takes?: T;
  /** Absent, a refusal throws as `readForm` does. */
  readonly invalid?: (ctx: ActionContext, refused: InvalidForm, bound: BoundValue<Bound>) => Answer;
  readonly failed?: FailedAnswer<NoInfer<Answer>>;
  readonly run: (
    ctx: ContextFor<Asks, Weighs, Each>,
    input: z.infer<Schema>,
    bound: BoundValue<Bound>,
  ) => Promise<Answer>;
};

export type FailedAnswer<Answer> = Pick<FailureOptions, "severity"> & {
  readonly action: string;
  readonly answer: () => Answer;
};

function boundTripId(bound: unknown): string | undefined {
  if (typeof bound !== "object" || bound === null || !("tripId" in bound)) return undefined;
  return typeof bound.tripId === "string" ? (uuidParam(bound.tripId) ?? undefined) : undefined;
}

/** Same pipeline as {@link defineAction}, `run` returning what the control shows. Session and gate refusals still throw. */
export function defineAnswer<
  Answer,
  Schema extends z.ZodType = typeof noFields,
  Bound extends BoundSchema = undefined,
  T extends Takes = "form",
  Asks extends GateOnBound<Bound> | undefined = undefined,
  Weighs extends GateOnBound<Bound> | undefined = undefined,
  Each extends NamedGates | undefined = undefined,
>(
  spec: AnswerSpec<Schema, Answer, Bound, T, Asks, Weighs, Each>,
): AnswerAction<Answer, Bound, T, Schema>;
export function defineAnswer<Answer>(
  spec: OpenSpec<Answer> & {
    readonly takes?: Takes;
    readonly invalid?: Invalid<Answer>;
    readonly failed?: FailedAnswer<Answer>;
  },
): (...args: unknown[]) => Promise<Answer> {
  const action = async (...args: unknown[]): Promise<Answer> => {
    const last = args.at(-1);
    const { ctx, bound, form, run } = await openPipeline(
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
    const work = () => run(parsed.data);
    const { failed } = spec;
    const answer = failed
      ? await answerOrRecord(failed.action, work, failed.answer, {
          severity: failed.severity,
          shopId: ctx.shopId,
          tripId: boundTripId(bound),
        })
      : await work();
    flush(ctx);
    return answer;
  };
  return declare(action, spec);
}

type Pipeline<Answer> = {
  ctx: OpenContext;
  bound: unknown;
  form: FormData;
  run: (input: unknown) => Promise<Answer>;
};

/** A refused bound value names nothing. */
async function openPipeline<Answer>(
  spec: OpenSpec<Answer>,
  args: unknown[],
  posted: unknown,
): Promise<Pipeline<Answer>> {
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
    opened = await openContext(spec.gate(bound), session);
  } else {
    opened = await openContext(spec.gate);
    bound = readBound();
  }
  const form = posted instanceof FormData ? posted : new FormData();
  const ctx = { ...opened, form };
  return { ctx, bound, form, run: gatedRun(spec, ctx, bound) };
}

function gatedRun<Answer>(
  spec: OpenSpec<Answer>,
  opened: OpenContext,
  bound: unknown,
): (input: unknown) => Promise<Answer> {
  const passes = (gate: ActionGate) => () =>
    passesGate(opened.db, opened.shopId, opened.personId, gate.allow);
  const allows = async (name: string) => {
    const gate = spec.weighsEach?.[name];
    if (!gate) throw new Error(`no gate declared as ${name}`);
    return passes(gate)();
  };
  const ctx = { ...opened, allows };
  if (spec.asks) {
    const asked = spec.asks(bound);
    const asking = {
      ...ctx,
      allowed: passes(asked),
      refuse: (at?: string, extra?: NoticeExtra) => ctx.refuseOn(asked, at, extra),
    };
    return (input) => spec.run(asking, input, bound);
  }
  if (spec.weighs) {
    const weighing = { ...ctx, allowed: passes(spec.weighs(bound)) };
    return (input) => spec.run(weighing, input, bound);
  }
  return (input) => spec.run(ctx, input, bound);
}

/** For actions answering inline. Every refusal throws. */
export async function actionContext(gate: ActionGates): Promise<ActionContext> {
  return openContext(gate);
}

type Stale = [path: string, type?: "layout" | "page"];
type OpenContext = ActionContext & {
  readonly stale: Stale[];
  readonly refuseOn: (gate: ActionGate, at?: string, extra?: NoticeExtra) => never;
};

async function openContext(gate: ActionGates, signedIn?: StaffSession): Promise<OpenContext> {
  const session = signedIn ?? (await requireStaffSession());
  const db = await getDb();
  const { shopId, personId, shopSlug } = session.user;
  const path = (...segments: (string | number)[]) => shopPath(shopSlug, ...segments);
  const refuseOn = (
    { refusal }: ActionGate,
    at: string = path(...(refusal.landing ?? [])),
    extra?: NoticeExtra,
  ): never => arrive({ path: at, notice: refusal.notice, extra });
  if (gate !== "staff") {
    for (const each of gate)
      if (!(await passesGate(db, shopId, personId, each.allow))) refuseOn(each);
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

/** Revalidate, then land. Exported for an inline action's refusal. */
export function arrive<Code extends string>(landing: Landing<Code>): never {
  for (const path of landing.also ?? []) revalidatePath(path);
  const notice: string | undefined = landing.notice;
  const to = notice === undefined ? landing.path : noticeUrl(landing.path, notice, landing.extra);
  // An off-site hand-off has no page to mark stale.
  if (/^https?:\/\//.test(landing.path)) redirect(to);
  revalidateAndRedirect(pathOnly(landing.path), to);
}

/** `revalidatePath` keys on the pathname. */
function pathOnly(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}
