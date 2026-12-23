export function aMediaQueryList(media: string, matches: boolean): MediaQueryList {
  return Object.assign(new EventTarget(), {
    media,
    matches,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
  });
}

export function anIntersectionEntry(
  target: Element,
  isIntersecting: boolean,
): IntersectionObserverEntry {
  const rect = target.getBoundingClientRect();
  return {
    target,
    isIntersecting,
    intersectionRatio: isIntersecting ? 1 : 0,
    boundingClientRect: rect,
    intersectionRect: rect,
    rootBounds: null,
    time: 0,
  };
}

export function anIntersectionObserver(): IntersectionObserver {
  return {
    root: null,
    rootMargin: "0px",
    scrollMargin: "0px",
    thresholds: [0],
    observe: () => {},
    unobserve: () => {},
    disconnect: () => {},
    takeRecords: () => [],
  };
}

export function aResizeObserver(): ResizeObserver {
  return { observe: () => {}, unobserve: () => {}, disconnect: () => {} };
}

export function computedStyle(
  values: Partial<
    Record<"scrollPaddingTop" | "direction" | "paddingInlineStart" | "paddingInlineEnd", string>
  >,
): CSSStyleDeclaration {
  return Object.assign(document.createElement("div").style, values);
}
