// Runs inside the PADI Pros' Site, through chrome.scripting.executeScript, so
// this function must stand alone: no references outside its own body.

/**
 * Wait for PADI's student form and fill in what DiveDay knows; never press anything. The staffer
 * opens the form, checks it and submits it. False when the page asks to sign in.
 *
 * It fills once, only when exactly one first-name box and one last-name box show, and nothing at
 * all when any box it knows already holds something else: that form is another person's.
 */
function fillPadiStudentForm(query, origins, signInPath) {
  const NAMES = {
    first: /\b(first|given)\s*name\b/i,
    last: /\b(last|family)\s*name\b|\bsurname\b/i,
    birth: /\b(birthday|birth\s*date|date\s*of\s*birth|dob)\b/i,
    email: /\be\s?mail\b/i,
    certified:
      /\b(certification|completion)\s*date\b|\bdate\s*(certified|completed|of\s*(certification|completion))\b/i,
  };
  const SOMEONE_ELSE =
    /\b(search|filter|find|parent|guardian|emergency|contact|instructor|confirm|verify)\b/i;
  function rawWords(box) {
    return [
      box.name,
      box.id,
      box.placeholder,
      box.getAttribute("aria-label"),
      ...Array.from(box.labels || [], (label) => label.textContent),
    ].filter(Boolean);
  }
  function kindOf(box) {
    const words = rawWords(box)
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ");
    if (SOMEONE_ELSE.test(words)) return null;
    return Object.keys(NAMES).find((kind) => NAMES[kind].test(words)) ?? null;
  }
  function visible(box) {
    for (let at = box; at; at = at.parentElement) {
      const style = window.getComputedStyle(at);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  }
  function asksToSignIn() {
    return (
      !origins.includes(location.origin) ||
      new RegExp(signInPath, "i").test(location.pathname) ||
      Array.from(document.querySelectorAll('input[type="password"]')).some(visible)
    );
  }
  /** The date as this box takes it, or null when the box does not say: 04/05 is never guessed at. */
  function dateFor(box, iso) {
    if (!iso) return null;
    if (box.type === "date") return iso;
    const format = /\b(mm|dd|yyyy)([/.-])(mm|dd)\2(yyyy|dd)\b/i.exec(rawWords(box).join(" "));
    if (!format) return null;
    const [yyyy, mm, dd] = iso.split("-");
    const parts = { yyyy, mm, dd };
    const order = [format[1], format[3], format[4]].map((part) => part.toLowerCase());
    if (new Set(order).size !== 3) return null;
    return order.map((part) => parts[part]).join(format[2]);
  }
  if (asksToSignIn()) return false;

  let observer;
  let timer;
  let writing = false;
  function stop() {
    observer?.disconnect();
    if (timer) clearTimeout(timer);
    window.removeEventListener("pagehide", stop);
    document.removeEventListener("input", onEdit, true);
    query = null;
  }
  function onEdit(event) {
    if (!writing && event.target instanceof HTMLInputElement && kindOf(event.target)) stop();
  }
  function attempt() {
    if (!query || asksToSignIn()) return;
    const boxes = Array.from(document.querySelectorAll("input")).filter(
      (box) =>
        ["text", "date", "email"].includes(box.type) &&
        !box.disabled &&
        !box.readOnly &&
        visible(box),
    );
    const byKind = { first: [], last: [], birth: [], email: [], certified: [] };
    for (const box of boxes) byKind[kindOf(box)]?.push(box);
    if (byKind.first.length !== 1 || byKind.last.length !== 1) return;
    const [first] = byKind.first;
    const form = first.closest("form, dialog, [role='dialog']") ?? document.body;
    if (!form.contains(byKind.last[0])) return;
    const only = (kind) => {
      const inForm = byKind[kind].filter((box) => form.contains(box));
      return inForm.length === 1 ? inForm[0] : null;
    };
    const birth = only("birth");
    const certified = only("certified");
    const fields = [
      [first, query.firstName],
      [byKind.last[0], query.lastName],
      [birth, birth && dateFor(birth, query.birthDate)],
      [only("email"), query.email],
      [certified, certified && dateFor(certified, query.certifiedOn)],
    ].filter(([box]) => box);
    const same = (a, b) => a.trim().toLowerCase() === (b ?? "").trim().toLowerCase();
    if (fields.some(([box, value]) => box.value && !same(box.value, value))) return stop();
    writing = true;
    for (const [box, value] of fields) {
      if (!value || box.value) continue;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, value);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new Event("change", { bubbles: true }));
    }
    writing = false;
    stop();
  }
  observer = new MutationObserver(attempt);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  timer = setTimeout(stop, 600_000);
  window.addEventListener("pagehide", stop, { once: true });
  document.addEventListener("input", onEdit, true);
  attempt();
  return true;
}

globalThis.DiveDayCertCheck = Object.assign(globalThis.DiveDayCertCheck || {}, {
  fillPadiStudentForm,
});
