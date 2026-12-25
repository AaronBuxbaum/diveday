# Debug: Playwright flakes, races and hydration

Part of the **debug** skill ([SKILL.md](SKILL.md)). Read it when a Playwright spec fails intermittently, times out, or a page renders but never responds.

## Test "it's just slow" before you believe it

Contention is almost always present and rarely the cause; it widens the window a race loses in, which is why a race gets worse under two workers. Run the one experiment that tells them apart: **double the timeout** (`playwright.config.ts`'s `expect`/`timeout`, never committed) **and rerun on a freshly started server**. If the same assertion still fails at 2 to 4 times the budget, the operation is stuck or already wrong, and waiting will never fix it:

- **Stuck**: an awaited call with no timeout of its own, such as a raw `dns.lookup()` or `fetch(` with no `AbortController`, or a DB call outside a statement timeout. `DIVEDAY_DISABLE_EXTERNAL_HTTP` covers only the call sites that check it, so grep `src/lib` and `src/db` for the primitive.
- **Already wrong**: the value was lost before the assertion began, most often because the **first** `.fill()` or `.click()` after `page.goto()` or a `<Link>` transition raced hydration and was overwritten. `test-results/<spec>/error-context.md` proves it: the field still shows its server-rendered value. Put the vulnerable interaction last, right before the submit, after others have proven the page settled.

A `Protocol error … session closed` in the same block as `Test timeout of Nms exceeded` is Playwright tearing the page down, not a Chromium crash. Read the primary error first.

## State lost to a second render belongs in the layout

A page under `cacheComponents` can remount its dynamic content up to about a second after it first looks interactive, after the network has gone idle, and drop what was just ticked. Prove it by logging each mount from the component's own effect and reading it with `page.on("console", …)`.

Fix the app, not the test. A route's `layout.tsx` stays mounted across a same-route render, so state that must survive a mutate-then-redirect goes there, with a `usePathname()`-keyed reset so it still clears on a real navigation (ADR 20260801-cache-components-activity-state). The test then needs only `data-hydrated`. If your best fix is a fixed wait or a stability poll, you have not found the boundary that re-renders.

## The reused-server trap

`pnpm exec playwright test <file>` run again and again against one `next start` resets only what `resetDemoSchedule` touches, so a setting a test changed stays changed. A failure on rerun 2 but not rerun 1 is a missing reset line, not your bug. Restart the server between diagnostic runs.

**A whole-suite local run that fails only in its tail** is the same trap: each worker's server lives through far more tests than on CI, so a reset cost that grows with the server's age ends in timeouts `while setting up "demoReset"`, in specs the diff never touched. Do not write it off as a loaded machine. Time resets in a loop against a bare server:

```sh
curl -w "%{time_total}" -X POST -H "authorization: Bearer $DIVEDAY_E2E_SECRET" 127.0.0.1:$E2E_BASE_PORT/api/test/reset
```

A flat curve clears the server; a rising one is a real defect (`src/app/api/test/reset/reclaim.test.ts` guards the known one). First confirm no earlier probe's server still holds that port.

## A race is fixed by naming what you wait for

`pnpm check:repo e2e-hygiene` refuses sleeps, `networkidle` and retry shims because each moves the race instead of closing it. Wait, with an auto-retrying `expect(locator)`, for an element that **exists only after** the work completed: the destination page's own content, one its `loading.tsx` skeleton never draws. Never wait for a spinner to go or for time to pass. Under streaming, "the page navigated" and "the content exists" are separate events, so a URL wait races too.

## A page body that never hydrates is a hidden tab, not a broken build

React reveals streamed Suspense content on an animation frame, and a hidden document never gets one. Everything below a `loading.tsx` boundary then stays a skeleton with no React fiber, in dev and production builds alike. Claude Code's Browser pane is permanently hidden. Ask the page first:

```js
({ hidden: document.hidden, staged: document.querySelectorAll('div[id^="S:"]').length,
   queued: window.$RB && window.$RB.length })
```

`hidden: true` with a non-empty `$RB` is this and nothing else. A screenshot forces a frame and repairs it, so one page can read broken and then fine. Look at UI through `node scripts/screenshot.mjs` or a Playwright page; use the Browser pane to read a DOM, never to decide whether the app works.
