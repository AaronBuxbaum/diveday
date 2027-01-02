import { z } from "zod";

/** A result, not a throw: callers keep their own refusals. Failures name fields by code (`src/lib` holds no copy). */
export type FormParse<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      fields: string[];
      /** Only for a schema whose messages are codes (`onboardSchema`); zod's English defaults never reach a reader. */
      messages: string[];
    };

/** A repeated name is the array of its values, where `Object.fromEntries` would keep only the last. */
export function formFields(
  formData: FormData,
): Record<string, FormDataEntryValue | FormDataEntryValue[]> {
  // No prototype: a field named `__proto__` is an ordinary key.
  const fields: Record<string, FormDataEntryValue | FormDataEntryValue[]> = {};
  Object.setPrototypeOf(fields, null);
  for (const name of new Set(formData.keys())) {
    const values = formData.getAll(name);
    const [only] = values;
    fields[name] = only !== undefined && values.length === 1 ? only : values;
  }
  return fields;
}

/** Absent fields reach the schema as `undefined`. */
export function parseForm<Schema extends z.ZodType>(
  schema: Schema,
  formData: FormData,
): FormParse<z.infer<Schema>> {
  return parseValue(schema, formFields(formData));
}

export function parseValue<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): FormParse<z.infer<Schema>> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const fields = [
    ...new Set(
      parsed.error.issues.map((issue) => (issue.path.length > 0 ? String(issue.path[0]) : "")),
    ),
  ];
  return { ok: false, fields, messages: parsed.error.issues.map((issue) => issue.message) };
}

/** As `formData.get(name)`: the first value, or `null`. For actions that narrow the value themselves. */
export function formValue() {
  return z.unknown().optional().transform(firstEntry);
}

function firstEntry(value: unknown): FormDataEntryValue | null {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" || first instanceof File ? first : null;
}

/** As `String(formData.get(name) ?? "")`. */
export function text() {
  return z
    .unknown()
    .optional()
    .transform((value) => String(firstEntry(value) ?? ""));
}

/** As `FormData.getAll`. */
export function allValues() {
  return z
    .unknown()
    .optional()
    .transform((value): FormDataEntryValue[] =>
      (value === undefined ? [] : Array.isArray(value) ? value : [value]).filter(
        (entry): entry is FormDataEntryValue => typeof entry === "string" || entry instanceof File,
      ),
    );
}

/** As `String(formData.get(name) ?? "").trim()`. */
export function trimmedText() {
  return z
    .unknown()
    .optional()
    .transform((value) => String(firstEntry(value) ?? "").trim());
}

/** For schemas of fields that cannot refuse; the impossible refusal throws. */
export function readForm<Schema extends z.ZodType>(
  schema: Schema,
  formData: FormData,
): z.infer<Schema> {
  const parsed = parseForm(schema, formData);
  if (!parsed.ok) throw new Error(`form refused: ${parsed.fields.join(", ")}`);
  return parsed.data;
}

/** First value only; an absent one reaches `schema` as `absent`. */
export function single<Schema extends z.ZodType>(schema: Schema, absent?: string) {
  return z.preprocess((value) => {
    const first: unknown = Array.isArray(value) ? value[0] : value;
    return first === undefined ? absent : first;
  }, schema);
}

/** Empty and absent both read as `undefined`, as `formData.get(name) || undefined`. */
export function blankAsAbsent<Schema extends z.ZodType>(schema: Schema) {
  return z.preprocess((value) => firstEntry(value) || undefined, schema.optional());
}

/** On when the browser sent `on` (or the named value). */
export function checkbox(on = "on") {
  return z
    .unknown()
    .optional()
    .transform((value) => firstEntry(value) === on);
}
