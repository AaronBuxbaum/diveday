# 20261119-offline-roll-call-review — Hold unavailable offline observations for review

- **Status:** Accepted
- **Date:** 2026-11-19

## Context

An offline observation can return after its subject is unavailable. A per-event rejection would read as settled, letting the only copy expire. The reconnect batch can also contain independent observations and causal descendants.

## Decision

Every offline-manifest route speaks one roll-call protocol (`src/lib/boarding/roll-call-protocol.ts`); a device that sends another is told to reload (`426 offline_update_required`) and nothing is read or written. A new protocol replaces the old one outright: there is no window in which two are accepted.

Sync keeps an unavailable roll-call observation pending with a review marker. Its causal descendants are held for review; independent observations may sync. A seat observation reconciles only while its signed meeting, assignment and causal context remain current; a held one stays for review, and a previously accepted unbound mark is not proof of the current meeting. Held notes still receive the server's erasure and unverified-snapshot dispositions. Staff use manual roll call and review the observation; this is neither automatic reconciliation nor a server receipt.

Crew observations use the same meeting witness and a continuous crew-assignment identity. A held crew observation stays on the device: staff open the current live roll call, record a fresh count, and explicitly discard the saved observation. An accepted offline observation carries a witnessed meeting day; when server evidence lacks one, a witnessed current count records the person while that observation stays unresolved, and an owner checks the departure log. Automatic replay after a restore is unsupported; the restore stop is in the [runbook](../../engineering/backup-and-restore-runbook.md).

A saved mark is read only through the server's evidence for it (`rollCallContext`); a row with no evidence reads as nobody has said.

The device store is `src/features/boarding/offline/`, its screens `src/features/boarding/offline-manifest/`; the protocol and response types stay in `src/lib/boarding/`, which the server and worker read. The device store is versioned as a whole. Raising the IndexedDB version drops everything saved under an earlier one, and a copy is re-saved from the server rather than migrated. A blocked upgrade fails rather than continuing later.

Expiry and its 28-day pending grace hold; at the ceiling the device deletes the envelope and records a loss notice, never the observation. Review does not guarantee indefinite retention.

## Alternatives considered

- **Settle the rejection** — may discard the only offline evidence.
- **Refuse the whole batch** — blocks unrelated observations and can hide note-erasure dispositions.
- **Retain the whole roster indefinitely** — retains shared-device contact and medical data beyond its privacy boundary.

## Consequences

The device shows unresolved observations without reporting them accepted; another device is not fenced by its local marker. The current schedule can still differ after an edit and revert, and recovery across restore, older provider writers, and rare erasure races are not solved. Use manual roll call; keep the restore cutover stop. Revisit when a durable review receipt, meeting generation, minimized retention and provider writer drain are available; that change ships as a new protocol and store version.
