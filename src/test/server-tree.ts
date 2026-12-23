import { isValidElement, type ReactElement } from "react";
import { callable } from "./callable";

export type Props = Record<string, unknown> & { children?: unknown };
export type Element = ReactElement<Props>;

const AsyncFunction = (async () => undefined).constructor;

export async function drawn(
  node: unknown,
  through: ReadonlySet<unknown> = new Set(),
): Promise<unknown> {
  const settled = await node;
  if (Array.isArray(settled)) return Promise.all(settled.map((child) => drawn(child, through)));
  if (!isValidElement<Props>(settled)) return settled;
  const element = settled;
  if (element.type instanceof AsyncFunction || through.has(element.type)) {
    if (typeof element.type === "function")
      return drawn(callable(element.type)(element.props), through);
  }
  const entries = await Promise.all(
    Object.entries(element.props ?? {}).map(
      async ([key, value]) => [key, await drawn(value, through)] as const,
    ),
  );
  return { ...element, props: Object.fromEntries(entries) };
}

export function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if (isValidElement<Props>(node)) {
    found.push(node);
    for (const value of Object.values(node.props ?? {})) everyElement(value, found);
  }
  return found;
}

export function elementsOf(node: unknown, type: unknown): Element[] {
  return everyElement(node).filter((element) => element.type === type);
}
