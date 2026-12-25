import { Component, isValidElement, type ReactElement } from "react";
import { type Element, everyElement, type Props } from "@/test/server-tree";

type FunctionComponent<P> = (props: P) => unknown;

function isElementOf<P>(node: unknown, component: FunctionComponent<P>): node is ReactElement<P> {
  return isValidElement(node) && node.type === component;
}

function isFunctionComponent(type: unknown): type is FunctionComponent<Props> {
  return typeof type === "function" && !(type.prototype instanceof Component);
}

export function anElement(node: unknown): Element {
  if (isValidElement<Props>(node)) return node;
  throw new Error("expected an element");
}

export function elementOf<P>(node: unknown, component: FunctionComponent<P>): ReactElement<P> {
  if (isElementOf(node, component)) return node;
  throw new Error(`expected a <${component.name}> element`);
}

export function drawnOf<P>(tree: unknown, component: FunctionComponent<P>): ReactElement<P>[] {
  return everyElement(tree).flatMap((node: unknown) =>
    isElementOf(node, component) ? [node] : [],
  );
}

export function onlyDrawn<P>(tree: unknown, component: FunctionComponent<P>): ReactElement<P> {
  const [first, ...rest] = drawnOf(tree, component);
  if (first && rest.length === 0) return first;
  throw new Error(`expected one <${component.name}>, found ${first ? rest.length + 1 : 0}`);
}

export function childElements(node: unknown): Element[] {
  const { children } = anElement(node).props;
  return (Array.isArray(children) ? children : [children]).map((child) => anElement(child));
}

export function callComponent({ type, props }: Element): unknown {
  if (isFunctionComponent(type)) return type(props);
  throw new Error("expected an element of a function component");
}

export function drawnInPlace(node: unknown, names: ReadonlySet<string>): unknown {
  if (Array.isArray(node)) return node.map((child) => drawnInPlace(child, names));
  if (!isValidElement<Props>(node)) return node;
  if (isFunctionComponent(node.type) && names.has(node.type.name))
    return drawnInPlace(callComponent(node), names);
  return {
    ...node,
    props: { ...node.props, children: drawnInPlace(node.props.children, names) },
  };
}
