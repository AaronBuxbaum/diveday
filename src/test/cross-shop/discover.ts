import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type BindingPattern,
  type Comment,
  type Node,
  type ParamPattern,
  type Program,
  parseSync,
  type TSSignature,
  type TSType,
} from "oxc-parser";

/**
 * **Which `src/db` functions take a shop, and what each parameter is called.**
 *
 * The cross-shop sweep (ADR 20261122-cross-shop-sweep) calls every database
 * function that takes a shop. It finds them by parsing the source with
 * `oxc-parser`, so a parameter's name is read, never guessed: a positional
 * `shopId`, a `shop` row, or a field of an object parameter. An object's fields
 * are read from a destructuring pattern or from its type: written inline, or a
 * type alias or interface declared in the file or imported from `src/`, through
 * intersections, unions (the first branch that reads fully), `Partial`, `Omit`
 * and `Pick`. A list of such objects (`Request[]`, `readonly Request[]`,
 * `Array<Request>`) is read as its element's fields and marked `each`, so a
 * shop named inside every request counts as taking a shop. A part of a type it
 * cannot read becomes one required field named
 * `…`, which nothing fills, so the function is "not fillable yet" rather than
 * called with a guess.
 */

/** One value a function takes: a positional parameter or a field of an object parameter. */
type Slot = { name: string; optional: boolean; typed?: TypedFill };

export const FILLED_NUMBER = 1;

export type TypedFill =
  | { value: string | number | boolean }
  | { like: "now" | "windowStart" | "windowEnd" };

/**
 * A parameter: a plain value, an object whose fields were read, or (`each`) a
 * list of such objects.
 */
export type Param = Slot & { fields?: Slot[]; each?: true };

/** `no-shop-ok: <why>` directly above a function that takes no shop (ADR 20261122-cross-shop-sweep). */
export type NoShopTag = { why: string };

export type DbFunction = { file: string; name: string; params: Param[]; tag?: NoShopTag };

const NO_SHOP_TAG = /^\s*(?:\/\/|\/\*\*?)?[\s*]*no-shop-ok:[ \t]*(\S.*?)[ \t]*$/m;

function tagInCommentsAbove(
  text: string,
  comments: readonly Comment[],
  start: number,
): NoShopTag | undefined {
  let from = start;
  for (const comment of comments.toReversed()) {
    if (comment.end > from || text.slice(comment.end, from).trim() !== "") continue;
    from = comment.start;
    const found = NO_SHOP_TAG.exec(comment.value);
    if (found) return { why: found[1] ?? "" };
  }
  return undefined;
}

/** The names a database handle goes by as a first parameter. */
const DB_PARAMETER_NAMES = new Set(["db", "tx"]);

/** The names that say "this is the shop the caller acts for". */
export const SHOP_SLOT_NAMES = new Set(["shopId", "expectedShopId"]);

/** The field that stands for a part of a type the reader could not see. */
export const UNSEEN = "…";

const VALUE = "=";

const scopeOf = new WeakMap<Node, TypeLookup>();
const inScope = (node: MaybeNode, lookup: TypeLookup) =>
  node ? (scopeOf.get(node) ?? lookup) : lookup;

type MaybeNode = Node | null | undefined;

type Parsed = { program: Program; comments: readonly Comment[]; text: string };

/** Finds a type declaration by name, as seen from one file. */
type TypeLookup = (name: string) => Node | undefined;

function keyName(key: MaybeNode): string | null {
  if (!key) return null;
  if (key.type === "Identifier") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
}

const unseen: Slot[] = [{ name: UNSEEN, optional: false }];
const isSeen = (slots: Slot[]) => !slots.some((slot) => slot.name === UNSEEN);

function literalValue(node: Node) {
  return node.type === "Literal" ? node.value : undefined;
}

/** The string literal keys of `"a" | "b"`. */
function literalKeys(type: MaybeNode): string[] {
  if (!type) return [];
  if (type.type === "TSUnionType") return type.types.flatMap(literalKeys);
  if (type.type === "TSLiteralType") {
    const value = literalValue(type.literal);
    return typeof value === "string" ? [value] : [];
  }
  return [];
}

/** The fields of a type, or null when it is not an object type. */
function fieldsOf(type: MaybeNode, lookup: TypeLookup, depth = 0): Slot[] | null {
  if (!type || depth > 8) return null;
  if (type.type === "TSParenthesizedType") {
    return fieldsOf(type.typeAnnotation, lookup, depth + 1);
  }
  if (type.type === "TSTypeLiteral") {
    return membersToSlots(type.members, lookup);
  }
  if (type.type === "TSInterfaceBody") {
    return membersToSlots(type.body, lookup);
  }
  if (type.type === "TSIntersectionType") {
    const branded = type.types.some((part) => part.type === "TSStringKeyword");
    if (branded) return null;
    return type.types.flatMap((part) => fieldsOf(part, lookup, depth + 1) ?? unseen);
  }
  if (type.type === "TSUnionType") {
    const branches = type.types.map((part) => fieldsOf(part, lookup, depth + 1));
    const objects = branches.filter((slots): slots is Slot[] => slots !== null);
    if (objects.length === 0) return null;
    return objects.find(isSeen) ?? objects[0] ?? null;
  }
  if (type.type === "TSTypeReference") {
    return referencedFields(
      keyName(type.typeName),
      type.typeArguments?.params ?? [],
      lookup,
      depth,
    );
  }
  if (type.type === "TSInterfaceDeclaration") {
    const own = fieldsOf(type.body, lookup, depth + 1) ?? unseen;
    const inherited = type.extends.flatMap(
      (heritage) => referencedFields(keyName(heritage.expression), [], lookup, depth + 1) ?? unseen,
    );
    return [...inherited, ...own];
  }
  if (type.type === "TSTypeAliasDeclaration") {
    return fieldsOf(type.typeAnnotation, lookup, depth + 1);
  }
  return null;
}

function referencedFields(
  name: string | null,
  args: readonly TSType[],
  lookup: TypeLookup,
  depth: number,
): Slot[] | null {
  if (!name || depth > 8) return null;
  const inner = () => fieldsOf(args[0], lookup, depth + 1) ?? unseen;
  switch (name) {
    case "Partial":
      return inner().map(({ name }) => ({ name, optional: true }));
    case "Readonly":
      return inner();
    case "Omit": {
      const dropped = new Set(literalKeys(args[1]));
      return inner().filter((slot) => !dropped.has(slot.name));
    }
    case "Pick": {
      const kept = new Set(literalKeys(args[1]));
      const from = inner();
      return isSeen(from) ? from.filter((slot) => kept.has(slot.name)) : unseen;
    }
    default: {
      const declared = lookup(name);
      return declared ? fieldsOf(declared, inScope(declared, lookup), depth + 1) : null;
    }
  }
}

function membersToSlots(members: readonly TSSignature[], lookup: TypeLookup): Slot[] {
  return members.flatMap((member) => {
    if (member.type !== "TSPropertySignature") return [];
    const name = keyName(member.key);
    return name
      ? [slot(name, Boolean(member.optional), member.typeAnnotation?.typeAnnotation, lookup)]
      : [];
  });
}

const WINDOW_START = /^(from|since|start|after|windowStart)/;
const WINDOW_END = /^(to|until|end|before|windowEnd)([A-Z]|$)/;

function inWindow(name: string, fill: TypedFill | undefined): TypedFill | undefined {
  if (!fill || !("like" in fill)) return fill;
  if (WINDOW_START.test(name)) return { like: "windowStart" };
  if (WINDOW_END.test(name)) return { like: "windowEnd" };
  return fill;
}

function slot(name: string, optional: boolean, type: MaybeNode, lookup: TypeLookup): Slot {
  const typed = optional ? undefined : inWindow(name, typedFill(type, lookup));
  return typed ? { name, optional, typed } : { name, optional };
}

function firstListed(value: MaybeNode, lookup: TypeLookup, depth: number): TypedFill | undefined {
  if (!value || depth > 8) return undefined;
  if (
    value.type === "TSAsExpression" ||
    value.type === "TSSatisfiesExpression" ||
    value.type === "ParenthesizedExpression"
  ) {
    return firstListed(value.expression, lookup, depth + 1);
  }
  if (value.type === "ArrayExpression") {
    const first = value.elements[0];
    return first?.type === "Literal" && typeof first.value === "string"
      ? { value: first.value }
      : undefined;
  }
  if (value.type === "CallExpression") {
    return keyName(value.callee) === "pgEnum"
      ? firstListed(value.arguments[1], lookup, depth + 1)
      : undefined;
  }
  if (value.type === "Identifier") {
    const listed = lookup(`${VALUE}${value.name}`);
    return firstListed(listed, inScope(listed, lookup), depth + 1);
  }
  return undefined;
}

function listedIn(query: MaybeNode, lookup: TypeLookup, depth: number): TypedFill | undefined {
  if (query?.type !== "TSTypeQuery") return undefined;
  const target = query.exprName;
  const listName =
    target.type === "TSQualifiedName" && keyName(target.right) === "enumValues"
      ? keyName(target.left)
      : keyName(target);
  const listed = listName ? lookup(`${VALUE}${listName}`) : undefined;
  return firstListed(listed, inScope(listed, lookup), depth + 1);
}

function typedFill(type: MaybeNode, lookup: TypeLookup, depth = 0): TypedFill | undefined {
  if (!type || depth > 8) return undefined;
  if (type.type === "TSParenthesizedType") {
    return typedFill(type.typeAnnotation, lookup, depth + 1);
  }
  if (type.type === "TSLiteralType") {
    const literal = literalValue(type.literal);
    return typeof literal === "string" ||
      typeof literal === "number" ||
      typeof literal === "boolean"
      ? { value: literal }
      : undefined;
  }
  if (type.type === "TSBooleanKeyword") {
    return { value: false };
  }
  if (type.type === "TSNumberKeyword") {
    return { value: FILLED_NUMBER };
  }
  if (type.type === "TSUnionType") {
    return type.types
      .map((member) => typedFill(member, lookup, depth + 1))
      .find((fill) => fill !== undefined);
  }
  if (type.type === "TSIndexedAccessType") {
    return type.indexType.type === "TSNumberKeyword"
      ? listedIn(unparenthesized(type.objectType), lookup, depth)
      : undefined;
  }
  if (type.type === "TSTypeReference") {
    const name = keyName(type.typeName);
    if (name === "Date") return { like: "now" };
    const declared = name ? lookup(name) : undefined;
    return declared?.type === "TSTypeAliasDeclaration"
      ? typedFill(declared.typeAnnotation, inScope(declared, lookup), depth + 1)
      : undefined;
  }
  if (type.type === "TSTypeAliasDeclaration") {
    return typedFill(type.typeAnnotation, lookup, depth + 1);
  }
  return undefined;
}

function unparenthesized(type: TSType): TSType {
  return type.type === "TSParenthesizedType" ? unparenthesized(type.typeAnnotation) : type;
}

/** The element type of `T[]`, `readonly T[]`, `Array<T>` or `ReadonlyArray<T>`, or null. */
function elementOf(type: TSType | undefined): TSType | null {
  if (!type) return null;
  if (type.type === "TSArrayType") return type.elementType;
  if (type.type === "TSTypeOperator" && type.operator === "readonly") {
    return elementOf(type.typeAnnotation);
  }
  if (type.type === "TSTypeReference") {
    const name = keyName(type.typeName);
    const args = type.typeArguments?.params ?? [];
    if ((name === "Array" || name === "ReadonlyArray") && args[0]) return args[0];
  }
  return null;
}

/** One declared parameter, as the sweep sees it. */
function readParam(node: ParamPattern, lookup: TypeLookup): Param {
  if (node.type === "RestElement") return { name: UNSEEN, optional: false };
  let target: BindingPattern = node.type === "TSParameterProperty" ? node.parameter : node;
  let optional = false;
  if (target.type === "AssignmentPattern") {
    optional = true;
    target = target.left;
  }
  if (target.type === "Identifier") {
    const name = target.name;
    const annotated = target.typeAnnotation?.typeAnnotation;
    // A `shop` row is filled whole; its fields are the shop's, not the call's.
    const element = elementOf(annotated);
    const fields =
      name === "shop" ? undefined : (fieldsOf(element ?? annotated, lookup) ?? undefined);
    const param: Param = {
      ...slot(name, optional || Boolean(target.optional), fields ? undefined : annotated, lookup),
      fields,
    };
    if (element && fields) param.each = true;
    return param;
  }
  if (target.type === "ObjectPattern") {
    const typed = fieldsOf(target.typeAnnotation?.typeAnnotation, lookup) ?? [];
    const fields: Slot[] = [];
    for (const property of target.properties) {
      const name = property.type === "Property" ? keyName(property.key) : null;
      if (!name) {
        fields.push(...unseen);
        continue;
      }
      const hasDefault = property.value?.type === "AssignmentPattern";
      const declared = typed.find((field) => field.name === name);
      const required = !hasDefault && !declared?.optional;
      fields.push(
        required && declared?.typed
          ? { name, optional: false, typed: declared.typed }
          : { name, optional: !required },
      );
    }
    return { name: "{}", optional: optional || fields.every((slot) => slot.optional), fields };
  }
  return { name: UNSEEN, optional: false };
}

/** The type aliases and interfaces a program declares, by name. */
function typeDeclarations(program: Program): Map<string, Node> {
  const index = new Map<string, Node>();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (
      declaration &&
      (declaration.type === "TSInterfaceDeclaration" ||
        declaration.type === "TSTypeAliasDeclaration")
    ) {
      const name = keyName(declaration.id);
      if (name && !index.has(name)) index.set(name, declaration);
    }
    if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        const name = keyName(declarator.id);
        if (name && declarator.init) index.set(`${VALUE}${name}`, declarator.init);
      }
    }
  }
  return index;
}

/**
 * Imported names (local name to source specifier and imported name), and the names a folder's
 * door re-exports from its siblings, so a type read through `@/db/<folder>` is found where it lives.
 */
function importsOf(program: Program): Map<string, { from: string; name: string }> {
  const imports = new Map<string, { from: string; name: string }>();
  for (const statement of program.body) {
    if (statement.type === "ExportNamedDeclaration" && statement.source) {
      const from = statement.source.value;
      for (const specifier of statement.specifiers) {
        const exported = keyName(specifier.exported);
        const local = keyName(specifier.local);
        if (exported && local) imports.set(exported, { from, name: local });
      }
      continue;
    }
    if (statement.type !== "ImportDeclaration") continue;
    const from = statement.source.value;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier") continue;
      const local = keyName(specifier.local);
      const imported = keyName(specifier.imported);
      if (local && imported) imports.set(local, { from, name: imported });
    }
  }
  return imports;
}

function exportedFunctions(
  file: string,
  { program, comments, text }: Parsed,
  lookup: TypeLookup,
): DbFunction[] {
  const found: DbFunction[] = [];
  const seen = new Set<string>();
  const add = (name: string | null, params: readonly ParamPattern[], start: number) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    const tag = tagInCommentsAbove(text, comments, start);
    const read = params.map((param) => readParam(param, lookup));
    found.push({ file, name, params: read, ...(tag && { tag }) });
  };
  for (const statement of program.body) {
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declaration = statement.declaration;
    if (declaration?.type === "FunctionDeclaration") {
      add(keyName(declaration.id), declaration.params, statement.start);
    } else if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        const init = declarator.init;
        if (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") {
          add(keyName(declarator.id), init.params, statement.start);
        }
      }
    }
  }
  return found;
}

/**
 * Parse `sources` (file name to text) and list each exported function.
 * `readImport(specifier, fromFile)` returns an imported module's text (or null),
 * so a type declared outside the sources is read where it lives.
 */
export function readFunctions(
  sources: Record<string, string>,
  readImport: (specifier: string, fromFile: string) => { file: string; text: string } | null = () =>
    null,
): DbFunction[] {
  const parsed = new Map<string, Parsed>();
  const parse = (file: string, text: string) => {
    let module = parsed.get(file);
    if (!module) {
      const { program, comments } = parseSync(file, text);
      module = { program, comments, text };
      parsed.set(file, module);
    }
    return module;
  };
  const lookupFrom = (file: string, program: Program, hops: number): TypeLookup => {
    const own = typeDeclarations(program);
    const imports = importsOf(program);
    const lookup: TypeLookup = (name) => {
      const local = own.get(name);
      if (local) scopeOf.set(local, lookup);
      if (local || hops > 3) return local;
      const prefix = name.startsWith(VALUE) ? VALUE : "";
      const imported = imports.get(name.slice(prefix.length));
      const module = imported && readImport(imported.from, file);
      if (!imported || !module) return undefined;
      const { program } = parse(module.file, module.text);
      return lookupFrom(module.file, program, hops + 1)(`${prefix}${imported.name}`);
    };
    return lookup;
  };
  return Object.entries(sources).flatMap(([file, text]) => {
    const source = parse(file, text);
    return exportedFunctions(file, source, lookupFrom(file, source.program, 0));
  });
}

/**
 * The database modules the sweep covers: every `src/db` source file, in its area folder or in a
 * folder module (`src/db/bookings/bookings/`), no tests, no test support, no schema, seed or export.
 */
export function dbModuleSources(root: string): Record<string, string> {
  const dir = path.join(root, "src/db");
  const wanted = (file: string) =>
    file.endsWith(".ts") &&
    !file.endsWith(".test.ts") &&
    !file.includes(".test-support.") &&
    file !== "index.ts";
  const walk = (relative: string): string[] =>
    readdirSync(path.join(dir, relative), { withFileTypes: true }).flatMap((entry) => {
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isFile()) return wanted(entry.name) ? [file] : [];
      if (
        !entry.isDirectory() ||
        (!relative && ["schema", "seed", "export"].includes(entry.name))
      ) {
        return [];
      }
      return walk(file);
    });
  return Object.fromEntries(
    walk("")
      .sort()
      .map((file) => [file, readFileSync(path.join(dir, file), "utf8")]),
  );
}

export function writtenTags(sources: Record<string, string>): number {
  return Object.values(sources).flatMap((text) => text.match(new RegExp(NO_SHOP_TAG, "gm")) ?? [])
    .length;
}

/**
 * A folder module's public functions only: the names its `index.ts` re-exports. Siblings export
 * helpers to each other that no caller outside the folder can reach.
 */
export function publicFolderFunctions(root: string, functions: DbFunction[]): DbFunction[] {
  const barrels = new Map<string, Set<string> | null>();
  const publicNames = (folder: string) => {
    if (barrels.has(folder)) return barrels.get(folder) ?? null;
    const index = path.join(root, "src/db", folder, "index.ts");
    const names = existsSync(index)
      ? new Set(
          [...readFileSync(index, "utf8").matchAll(/export\s*\{([^}]*)\}/g)].flatMap((match) =>
            match[1]
              .split(",")
              .map(
                (part) =>
                  part
                    .trim()
                    .split(/\s+as\s+/)
                    .pop() ?? "",
              )
              .filter((name) => name && !name.startsWith("type ")),
          ),
        )
      : null;
    barrels.set(folder, names);
    return names;
  };
  return functions.filter((fn) => {
    if (!fn.file.includes("/")) return true;
    return publicNames(path.posix.dirname(fn.file))?.has(fn.name) ?? true;
  });
}

/** Reads a module a `src/db` file imports, by `@/` alias or relative path. */
export function importReader(root: string) {
  return (specifier: string, fromFile: string): { file: string; text: string } | null => {
    const fromDir = path.dirname(path.join(root, "src/db", fromFile));
    const base = specifier.startsWith("@/")
      ? path.join(root, "src", specifier.slice(2))
      : specifier.startsWith(".")
        ? path.join(fromDir, specifier)
        : null;
    if (!base) return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      if (existsSync(candidate)) {
        return {
          file: path.relative(path.join(root, "src/db"), candidate),
          text: readFileSync(candidate, "utf8"),
        };
      }
    }
    return null;
  };
}

/** True when the function's first parameter is a database handle. */
export function takesDb(fn: DbFunction): boolean {
  return DB_PARAMETER_NAMES.has(fn.params[0]?.name ?? "");
}

/** True when the function says which shop it acts for. */
export function takesShop(fn: DbFunction): boolean {
  return fn.params
    .slice(1)
    .some(
      (param) =>
        SHOP_SLOT_NAMES.has(param.name) ||
        param.name === "shop" ||
        Boolean(
          param.fields?.some((field) => SHOP_SLOT_NAMES.has(field.name) || field.name === "shop"),
        ),
    );
}
