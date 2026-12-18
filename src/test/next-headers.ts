/**
 * What anything under test calls on `cookies()`: `get`, and the `set` and
 * `delete` a Server Action makes, which write through to `values` so the next
 * `cookies()` in the same test reads them back. `options` keeps the last
 * attributes each `set` was given, for a test about those.
 */
export function cookieJar(values: Record<string, string> = {}) {
  const options: Record<string, Record<string, unknown>> = {};
  return {
    get: (name: string) => (name in values ? { name, value: values[name] } : undefined),
    set: (name: string, value: string, attributes: Record<string, unknown> = {}) => {
      values[name] = value;
      options[name] = attributes;
    },
    delete: (name: string) => {
      delete values[name];
      delete options[name];
    },
    options,
  };
}
