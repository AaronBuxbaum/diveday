import {
  type DbFunction,
  type Param,
  SHOP_SLOT_NAMES,
  type TypedFill,
  takesDb,
  takesShop,
} from "./discover";

/**
 * **What the sweep does with each exported database function.**
 *
 * - `swept`: it takes a shop, and the sweep can fill every other required
 *   parameter by name, or its arguments are written by hand
 *   (`src/test/cross-shop/hand-filled.ts`) because its type cannot be read;
 * - `notShopScoped`: it takes no shop, and the allowlist says why;
 * - `notFillable`: it takes a shop, but a required parameter has a name the
 *   sweep does not know (listed in `missing`);
 * - `unclassified`: it takes no shop and the allowlist does not name it. The
 *   sweep fails on these, so a new function is covered or says why not;
 * - `staleAllowlist`: the allowlist names it but it takes a shop now.
 */
export type Verdict =
  | { kind: "swept"; fn: DbFunction; handFilled?: HandFill }
  | { kind: "notShopScoped"; fn: DbFunction; reason: string }
  | { kind: "notFillable"; fn: DbFunction; missing: string[] }
  | { kind: "unclassified"; fn: DbFunction }
  | { kind: "staleAllowlist"; fn: DbFunction };

/** `file.ts:functionName`, the key the allowlist and the report use. */
export function functionKey(fn: Pick<DbFunction, "file" | "name">): string {
  return `${fn.file}:${fn.name}`;
}

const ownIdName = (param: Param, field: string) => (field === "id" ? `${param.name}Id` : field);

function missingSlots(fn: DbFunction, fillable: ReadonlySet<string>): string[] {
  const missing: string[] = [];
  for (const param of fn.params.slice(1)) {
    if (param.name === "shop" || SHOP_SLOT_NAMES.has(param.name)) continue;
    if (param.fields) {
      if (param.optional) continue;
      for (const field of param.fields) {
        const shop = SHOP_SLOT_NAMES.has(field.name) || field.name === "shop";
        const fill = fillable.has(field.name) || fillable.has(ownIdName(param, field.name));
        if (!field.optional && !shop && !fill && !field.typed) {
          missing.push(`${param.name}.${field.name}`);
        }
      }
      continue;
    }
    if (!param.optional && !fillable.has(param.name) && !param.typed) missing.push(param.name);
  }
  return missing;
}

/**
 * The arguments after `db` for a function whose parameter type discovery cannot
 * read (a type inferred from a schema, say), written by hand per caller.
 */
export type HandFill = (perspective: Perspective) => unknown[];

export function classify(
  fn: DbFunction,
  fillable: ReadonlySet<string>,
  allowlist: ReadonlyMap<string, string>,
  handFilled: ReadonlyMap<string, HandFill> = new Map(),
): Verdict {
  const reason = allowlist.get(functionKey(fn));
  const byHand = handFilled.get(functionKey(fn));
  if (byHand) {
    // Swept by hand, so it cannot also be excused from the sweep.
    return reason === undefined
      ? { kind: "swept", fn, handFilled: byHand }
      : { kind: "staleAllowlist", fn };
  }
  if (!takesShop(fn)) {
    return reason === undefined
      ? { kind: "unclassified", fn }
      : { kind: "notShopScoped", fn, reason };
  }
  if (reason !== undefined) return { kind: "staleAllowlist", fn };
  const missing = missingSlots(fn, fillable);
  return missing.length === 0 ? { kind: "swept", fn } : { kind: "notFillable", fn, missing };
}

/** Every exported function that takes a database handle, classified. */
export function classifyAll(
  functions: DbFunction[],
  fillable: ReadonlySet<string>,
  allowlist: ReadonlyMap<string, string>,
  handFilled: ReadonlyMap<string, HandFill> = new Map(),
): Verdict[] {
  return functions.filter(takesDb).map((fn) => classify(fn, fillable, allowlist, handFilled));
}

/** The values one call is made with: the caller's shop, and a value for each known name. */
export type Perspective = { shop: { id: string }; values: Readonly<Record<string, unknown>> };

function byType(fill: TypedFill, perspective: Perspective): unknown {
  return "value" in fill ? fill.value : perspective.values[fill.like];
}

function fillParam(param: Param, perspective: Perspective): unknown {
  if (param.name === "shop") return perspective.shop;
  if (SHOP_SLOT_NAMES.has(param.name)) return perspective.shop.id;
  if (param.fields) {
    if (param.optional) return undefined;
    const object: Record<string, unknown> = {};
    for (const field of param.fields) {
      if (SHOP_SLOT_NAMES.has(field.name)) object[field.name] = perspective.shop.id;
      else if (field.name === "shop") object[field.name] = perspective.shop;
      else if (field.name in perspective.values)
        object[field.name] = perspective.values[field.name];
      else if (ownIdName(param, field.name) in perspective.values)
        object[field.name] = perspective.values[ownIdName(param, field.name)];
      else if (field.typed) object[field.name] = byType(field.typed, perspective);
      else if (!field.optional) throw new Error(`no value for ${param.name}.${field.name}`);
    }
    // A list parameter gets one request: enough to reach the write.
    return param.each ? [object] : object;
  }
  if (param.name in perspective.values) return perspective.values[param.name];
  if (param.typed) return byType(param.typed, perspective);
  if (param.optional) return undefined;
  throw new Error(`no value for ${param.name}`);
}

/** The arguments after `db` for one call of a swept function. */
export function argumentsFor(fn: DbFunction, perspective: Perspective): unknown[] {
  const args = fn.params.slice(1).map((param) => fillParam(param, perspective));
  while (args.length > 0 && args.at(-1) === undefined) args.pop();
  return args;
}
