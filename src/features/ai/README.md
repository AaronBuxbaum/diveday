# ai

The model calls: the shared Claude transport, the assists staff see, and the prompts that draft
text for a person to review.

## Owns

- The transport: `claude/` (the call, its dark switch, web fetch) and `claude-call-content.ts`.
- The assists: `assists/` (execution and usage), `assist-results.ts`, and one file per surface
  (`booking-ask-assists.ts`, `content-assists.ts`, `desk-assists.ts`, `file-assists.ts`,
  `inbox-assists.ts`, `review-assists.ts`).
- Drafting prompts: `description-draft.ts`, `website-reading.ts`.
- Whether a sent reply used its draft: `draft-use.ts` (the code only, for the founder's digest);
  the reply draft's golden set is `evals/assists/`.

## Does not own

Prompts that belong to another area's subject stay there (`src/features/gear/bench-note.ts`,
`src/features/waivers/waiver-draft.ts`, `src/features/sites/site-brief.ts`, …). The usage table is in `src/db/schema/`.

## Invariants

- A prompt module never reads medical data or the medical alert: `pnpm check:repo assist-prompts`.
- Dark is a normal state, never an error (ADR 20261018-claude-assists): with no key, external
  HTTP disabled, the shop's switch off or a spend cap reached, an assist answers "no assist" and
  the feature behind it works exactly as it does without Claude (`claude/dark.ts`).

## Every assist we send Claude

One row per `runAssist` feature key: where its prompt is written, which model role answers it,
and the most output it may ask for, which sets what the call reserves against the shop's cap
(`reservedMicroUsd`). `pnpm check:repo assist-prompts` fails when a key in `src/` has no row, a row
names a key nothing sends, or a prompt file has moved.

<!-- assist-index:start -->
| Key | Prompt | Model | Most output |
| --- | --- | --- | --- |
| `inbox_sort` | `src/lib/ai/assists/inbox.ts` | quick | 2,000 |
| `inbox_draft` | `src/lib/ai/assists/inbox.ts` | draft | 2,000 |
| `reply_translate` | `src/lib/ai/assists/inbox.ts` | quick | 4,000 |
| `import_mapping` | `src/lib/ai/assists/import-mapping.ts` | quick | 2,000 |
| `shop_translate` | `src/lib/ai/assists/shop-translate.ts` | quick, draft past 400 characters | 2,000 |
| `waiver_import` | `src/features/waivers/waiver-draft.ts` | draft | 16,000 |
| `setup_website` | `src/features/ai/website-reading.ts` | draft | 8,000 |
| `copywriter` | `src/features/ai/description-draft.ts` | draft | 1,200 |
| `booking_request` | `src/features/bookings/booking-request.ts` | quick | 1,000 |
| `call_note` | `src/features/bookings/booking-request.ts` | quick | 1,000 |
| `cert_scan` | `src/features/certifications/cert-scan.ts` | quick, then draft | 1,000 |
| `bench_note` | `src/features/gear/bench-note.ts` | quick | 500 |
| `gear_text` | `src/features/gear/rental-note.ts` | quick | 400 |
| `diver_dupes` | `src/features/people/same-person.ts` | quick | 600 |
| `site_brief` | `src/features/sites/site-brief.ts` | draft | 1,500 |
| `recap_line` | `src/features/after-the-dive/recap-line.ts` | quick | 500 |
| `review_flags` | `src/features/after-the-dive/review-flags.ts` | quick | 300 |
| `review_themes` | `src/features/after-the-dive/review-themes.ts` | quick | 1,500 |
| `monday_read` | `src/features/reports/monday-summary.ts` | draft | 1,200 |
<!-- assist-index:end -->

