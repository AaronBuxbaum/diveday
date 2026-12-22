export function ignoreShutterViewport() {
  const shutterOpen = () => window.innerWidth === 1 && window.innerHeight === 1;
  const swallow = (event: Event) => {
    if (shutterOpen()) event.stopImmediatePropagation();
  };
  window.addEventListener("resize", swallow, true);
  window.visualViewport?.addEventListener("resize", swallow, true);

  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    const list = matchMedia(query);
    list.addEventListener("change", swallow, true);
    return list;
  };

  window.ResizeObserver = class extends ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      super((entries, observer) => {
        if (!shutterOpen()) callback.call(observer, entries, observer);
      });
    }
  };
  window.IntersectionObserver = class extends IntersectionObserver {
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      super((entries, observer) => {
        if (!shutterOpen()) callback.call(observer, entries, observer);
      }, options);
    }
  };
}
