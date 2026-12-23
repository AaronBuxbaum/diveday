function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

export function callable(value: unknown): (...args: unknown[]) => unknown {
  if (isCallable(value)) return value;
  throw new Error(`expected a function, found ${typeof value}`);
}
