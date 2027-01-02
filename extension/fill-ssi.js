// Runs inside the agency's lookup page, through chrome.scripting.executeScript,
// so each function here must stand alone: no references outside its own body.
// SSI is the one manual lookup: the staffer accepts its terms and presses its
// button; this only fills in what DiveDay knows.

/** Fill visible SSI fields after the staffer reveals them; never submit or accept terms. */
function fillSsiManualForm(query, sample = false) {
  if (
    !sample &&
    (location.origin !== "https://my.divessi.com" ||
      location.pathname.replace(/\/+$/, "") !== "/online_diver_check")
  )
    return false;
  function words(box) {
    return [
      box.name,
      box.id,
      box.placeholder,
      box.getAttribute("aria-label"),
      ...Array.from(box.labels || [], (label) => label.textContent),
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ");
  }
  const found = sample
    ? document.querySelector("form")
    : document.querySelector("#show_diver_check");
  if (!found) return false;
  const root = found;
  let observer;
  let timer;
  let writing = false;
  function stop() {
    observer?.disconnect();
    if (timer) clearTimeout(timer);
    window.removeEventListener("pagehide", stop);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("input", onEdit, true);
    query = null;
  }
  function onEdit(event) {
    const target = event.target;
    if (
      !writing &&
      target instanceof HTMLInputElement &&
      root.contains(target) &&
      ["text", "date", "number"].includes(target.type)
    )
      stop();
  }
  function onChange(event) {
    onEdit(event);
    if (query && !writing) attempt();
  }
  function visible(box) {
    if (
      typeof box.checkVisibility === "function" &&
      !box.checkVisibility({ visibilityProperty: true })
    )
      return false;
    for (let at = box; at; at = at.parentElement) {
      const style = window.getComputedStyle(at);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  }
  function attempt() {
    if (
      !root.isConnected ||
      (!sample &&
        (location.origin !== "https://my.divessi.com" ||
          location.pathname.replace(/\/+$/, "") !== "/online_diver_check"))
    )
      return stop();
    /** @type {NodeListOf<HTMLInputElement>} */
    const inputs = root.querySelectorAll('input:not([type="hidden"])');
    const boxes = Array.from(inputs).filter(
      (box) => !box.disabled && !box.readOnly && ["text", "date"].includes(box.type),
    );
    function unique(pattern) {
      const matches = boxes.filter((box) => pattern.test(words(box)));
      return matches.length === 1 ? matches[0] : null;
    }
    const first = unique(/\b(first|given)\s*name\b/i);
    const last = unique(/\b(last|family)\s*name\b/i);
    if (
      !first ||
      !last ||
      !first.form ||
      first.form !== last.form ||
      !visible(first) ||
      !visible(last)
    )
      return;
    const birthday = unique(/\b(birthday|birth\s*date|date\s*of\s*birth)\b/i);
    if (query.birthDate && (!birthday || birthday.form !== first.form || !visible(birthday)))
      return;
    const fields = [
      [first, query.firstName],
      [last, query.lastName],
      [birthday?.form === first.form ? birthday : null, query.birthDate],
    ];
    // Do not combine the diver's information with a different person already
    // in the form, even if the conflicting box is currently hidden.
    /** @type {HTMLInputElement | null} */
    const masterId = root.querySelector("#verify-mid");
    if (
      masterId?.value ||
      fields.some(
        ([box, value]) =>
          box?.value && (!value || box.value.trim().toLowerCase() !== value.trim().toLowerCase()),
      )
    )
      return stop();
    writing = true;
    for (const [box, value] of fields) {
      if (!box || !value || box.value) continue;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(box, value);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new Event("change", { bubbles: true }));
    }
    writing = false;
    stop();
  }
  observer = new MutationObserver(attempt);
  observer.observe(root, { childList: true, subtree: true, attributes: true });
  timer = setTimeout(stop, 120_000);
  window.addEventListener("pagehide", stop, { once: true });
  document.addEventListener("change", onChange, true);
  document.addEventListener("input", onEdit, true);
  attempt();
  return true;
}

globalThis.DiveDayCertCheck = Object.assign(globalThis.DiveDayCertCheck || {}, {
  fillSsiManualForm,
});
