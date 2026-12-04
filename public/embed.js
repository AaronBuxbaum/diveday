/* DiveDay embed loader — Harbor (ADR 20260901-diveday-reimagined).
 *
 * One line on a shop's own website: <script async src="https://<diveday>/embed.js"></script>
 * Then any number of these, each a widget from Settings → Website embed:
 *
 *   <div data-diveday="calendar|grid|departure|courses|reviews" data-shop="<slug>"
 *        data-look="site|light" data-lang="auto|en-US|es-ES"
 *        [data-show="<trip id> on departure, <course slug> on courses"]></div>
 *   <a href="…" data-diveday="button|lightbox" data-shop="<slug>" data-look="site|light">Book a dive</a>
 *
 * The attribute names are a contract (src/lib/public-site/embed-snippets.ts pins them, and
 * src/lib/public-site/embed-loader.test.ts runs this file against a host page). Every
 * snippet works with this file missing: a button is a link, a framed kind is
 * an empty <div>. What this adds is the frame, its height, the host page's
 * colour and face when the look is "site", the contrast rule that keeps a
 * pale host colour readable under white text, and the lightbox sheet.
 */
(() => {
  const script = document.currentScript;
  let origin = "";
  try {
    origin = new URL(script?.src ? script.src : location.href).origin;
  } catch (_e) {
    return;
  }
  // A symbol on the element survives another copy of the loader, but is not
  // copied into a new widget when a CMS clones its markup.
  const mounted = Symbol.for("diveday.embed.mounted");
  const DIVEDAY_LAGOON = "#0e7490";
  const sheetStyle = document.createElement("style");

  function hostBrand(el) {
    // The host page's link colour, read off the element itself when it is a
    // link and off the nearest link otherwise, as #rrggbb.
    const probe = el.tagName === "A" ? el : el.closest("a") || document.querySelector("a[href]");
    const color = probe ? getComputedStyle(probe).color : "";
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color);
    if (!m) return null;
    const hex = `#${[m[1], m[2], m[3]].map((n) => `0${Number(n).toString(16)}`.slice(-2)).join("")}`;
    return hex;
  }
  function hostFont(el) {
    let family = getComputedStyle(el.parentElement || document.body).fontFamily || "";
    family = family.replace(/[^A-Za-z0-9 ,'"-]/g, "").slice(0, 120);
    return family || null;
  }
  // The light half of src/lib/shop-setup/brand.ts's derivation, for the one widget that
  // is not framed: a button is painted here, on the host page, so the rule
  // that darkens a pale colour until white reads on it (4.5:1) has to run here
  // too — Settings promises it ("the button darkens itself"), and a framed
  // widget gets it from the server. Same arithmetic, same 8% steps, same cap.
  function luminance(hex) {
    const channel = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const n = Number.parseInt(hex.slice(1), 16);
    return (
      0.2126 * channel((n >> 16) & 255) +
      0.7152 * channel((n >> 8) & 255) +
      0.0722 * channel(n & 255)
    );
  }
  function contrastOnWhite(hex) {
    return 1.05 / (luminance(hex) + 0.05);
  }
  function darken(hex, amount) {
    const n = Number.parseInt(hex.slice(1), 16);
    const part = (v) => `0${Math.round(v * (1 - amount)).toString(16)}`.slice(-2);
    return `#${part((n >> 16) & 255)}${part((n >> 8) & 255)}${part(n & 255)}`;
  }
  function readableFill(hex) {
    let fill = hex;
    for (let step = 0; step < 12 && contrastOnWhite(fill) < 4.5; step++) {
      fill = darken(fill, 0.08);
    }
    return fill;
  }
  function frameUrl(el, kind) {
    const slug = el.getAttribute("data-shop") || "";
    // Every framed kind is a path under /s/<slug>/embed/ (issue #2744):
    // the calendar included, so nothing in the query makes a frame.
    const url = new URL(`/s/${slug}/embed/${kind}`, origin);
    // A trip id on "departure", a course slug on "courses" (issue #1284) —
    // told apart by the kind, never by the value. Kept as a list rather than
    // an equality so the mirror in src/lib/public-site/embed-snippets.ts (SHOWS_ONE) has
    // an obvious counterpart here; src/lib/public-site/embed-loader.test.ts runs this file
    // against a host page and pins both.
    const show = el.getAttribute("data-show");
    if (show && (kind === "departure" || kind === "courses")) url.searchParams.set("show", show);
    const lang = el.getAttribute("data-lang");
    if (lang && lang !== "auto") url.searchParams.set("lang", lang);
    if ((el.getAttribute("data-look") || "site") === "site") {
      const brand = hostBrand(el);
      const font = hostFont(el);
      if (brand) url.searchParams.set("brand", brand);
      if (font) url.searchParams.set("font", font);
    }
    // The host page carries the credit (below), so the frame drops its own:
    // one line per widget, never two.
    url.searchParams.set("credit", "host");
    return url.toString();
  }
  // The lightbox's link is the real page, so it still works with this file
  // missing; the sheet frames that page's twin under /s/<slug>/embed/ —
  // the schedule's is the calendar, a departure's is embed/trip/<id>.
  function framedHref(href) {
    const match = /^\/s\/([^/]+)(?:\/trips\/([^/]+))?\/?$/.exec(href.pathname);
    // Only DiveDay's own pages have a twin under embed/; anything else is
    // left as the link wrote it.
    if (match && href.origin === origin) {
      href.pathname = match[2]
        ? `/s/${match[1]}/embed/trip/${match[2]}`
        : `/s/${match[1]}/embed/calendar`;
    }
    return href;
  }
  function frame(el, kind) {
    const iframe = document.createElement("iframe");
    iframe.src = frameUrl(el, kind);
    iframe.title = el.getAttribute("data-title") || "DiveDay";
    iframe.loading = "lazy";
    iframe.setAttribute("data-diveday-frame", kind);
    iframe.style.cssText =
      "width:100%;max-width:100%;border:0;display:block;height:" +
      (kind === "calendar" ? "1250px" : "480px");
    el.appendChild(iframe);
    // The crawlable credit, on the host page itself: a search engine folds no
    // iframe into the page it sits in, so the link outside the frame is the
    // one that counts as the shop's — and the frame, told so, draws none.
    const credit = document.createElement("a");
    const creditUrl = new URL("/", origin);
    creditUrl.searchParams.set("utm_source", "embed");
    creditUrl.searchParams.set("utm_medium", "widget");
    creditUrl.searchParams.set("utm_campaign", el.getAttribute("data-shop") || "");
    credit.href = creditUrl.toString();
    credit.target = "_blank";
    credit.rel = "noopener";
    credit.setAttribute("data-diveday-credit", "");
    credit.textContent = el.getAttribute("data-credit") || "Bookings by DiveDay";
    credit.style.cssText =
      "display:block;margin-top:6px;font:12px/1.4 inherit;color:#5b6f77;text-decoration:none";
    el.appendChild(credit);
    return iframe;
  }
  function styleButton(el) {
    let fill = DIVEDAY_LAGOON;
    if ((el.getAttribute("data-look") || "site") === "site") {
      const brand = hostBrand(el);
      if (brand) fill = readableFill(brand);
    }
    el.style.background = fill;
    el.style.color = "#fff";
    el.style.cssText +=
      ";display:inline-block;padding:12px 24px;font:600 15px/1 inherit;text-decoration:none;border-radius:10px";
  }
  function lightbox(el) {
    styleButton(el);
    el.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      // A native modal <dialog> is the sheet itself: the browser supplies the
      // top layer, the inert page behind it, the Tab loop, Escape (also from
      // inside the frame) and the backdrop. Everything below is explicit
      // because the host page's own `dialog {}` and `*` rules apply to it.
      const dialog = document.createElement("dialog");
      dialog.setAttribute("data-diveday-lightbox", "");
      dialog.setAttribute("aria-label", el.textContent || "DiveDay");
      if (!sheetStyle.isConnected) {
        // One stylesheet, every declaration !important: it outranks the host's
        // `dialog {}` and `*` rules where an inline style would lose to an
        // !important one, and it is the only way to reach ::backdrop. `dvh`
        // where the browser has it, so a phone's own chrome never hides the
        // bottom of the sheet; the `vh` line stays for the ones that do not.
        sheetStyle.textContent =
          "dialog[data-diveday-lightbox]{position:fixed!important;inset:0!important;margin:auto auto 0!important;padding:0!important;border:0!important;box-sizing:content-box!important;display:block!important;width:100%!important;max-width:720px!important;height:min(92vh,900px)!important;height:min(92dvh,900px)!important;max-height:none!important;background:#fff!important;border-radius:18px 18px 0 0!important;overflow:hidden!important}" +
          "dialog[data-diveday-lightbox]::backdrop{background:rgba(12,42,53,.55)!important}";
        document.head.appendChild(sheetStyle);
      }
      const close = document.createElement("button");
      close.type = "button";
      close.setAttribute("aria-label", "Close");
      close.textContent = "×";
      close.style.cssText =
        "position:absolute;top:8px;right:8px;width:44px;height:44px;border:0;border-radius:999px;background:rgba(12,42,53,.08);font:24px/1 system-ui,sans-serif;cursor:pointer;z-index:1";
      const iframe = document.createElement("iframe");
      const href = framedHref(new URL(el.getAttribute("href"), origin));
      const lang = el.getAttribute("data-lang");
      if (lang && lang !== "auto") href.searchParams.set("lang", lang);
      if ((el.getAttribute("data-look") || "site") === "site") {
        const brand = hostBrand(el);
        const font = hostFont(el);
        if (brand) href.searchParams.set("brand", brand);
        if (font) href.searchParams.set("font", font);
      }
      iframe.src = href.toString();
      iframe.title = el.textContent || "DiveDay";
      iframe.style.cssText = "width:100%;height:100%;border:0;display:block";
      // The host page holds still under the sheet (a modal dialog makes it
      // inert but does not stop it scrolling).
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      // Escape and the close button both end in `close`; the dialog itself is
      // the backdrop's click target, as the frame covers the rest of the sheet.
      dialog.addEventListener("close", () => {
        dialog.remove();
        document.body.style.overflow = previousOverflow;
        el.focus();
      });
      close.addEventListener("click", () => dialog.close());
      dialog.addEventListener("click", (e) => {
        if (e.target === dialog) dialog.close();
      });
      dialog.appendChild(close);
      dialog.appendChild(iframe);
      document.body.appendChild(dialog);
      dialog.showModal();
      close.focus();
    });
  }
  function mount(el) {
    if (el[mounted]) return;
    el[mounted] = true;
    const kind = el.getAttribute("data-diveday");
    if (kind === "button") styleButton(el);
    else if (kind === "lightbox") lightbox(el);
    else if (
      kind === "calendar" ||
      kind === "grid" ||
      kind === "departure" ||
      kind === "courses" ||
      kind === "reviews"
    )
      frame(el, kind);
  }
  function mountAll() {
    const nodes = document.querySelectorAll("[data-diveday]");
    for (let i = 0; i < nodes.length; i++) mount(nodes[i]);
  }
  // A framed widget reports its own height, so the frame never scrolls inside
  // the shop's page. Only our own origin is believed. A report of exactly 0 is
  // a widget with nothing to show (the reviews of a shop with none published):
  // the frame and its credit fold away, and come back on the next real report.
  // Anything else keeps the 120px floor, so a garbled number never hides a
  // widget that has content (#2317).
  window.addEventListener("message", (event) => {
    if (event.origin !== origin || !event.data || event.data.type !== "diveday:height") return;
    const empty = event.data.height === 0;
    const frames = document.querySelectorAll("iframe[data-diveday-frame]");
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow === event.source) {
        frames[i].style.height = empty
          ? "0px"
          : `${Math.max(120, Math.min(4000, Number(event.data.height) || 0))}px`;
        const credit = frames[i].nextElementSibling;
        if (credit?.hasAttribute("data-diveday-credit")) {
          credit.style.display = empty ? "none" : "block";
        }
      }
    }
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountAll);
  else mountAll();
})();
