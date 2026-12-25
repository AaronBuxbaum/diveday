# H-20261224-back-on-notices: Who hears that a called-off departure is back on?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**When staff reinstate a called-off departure, who is told?** The crew and the divers had all heard it was off, and nothing told either that it sails after all (issue #5576).

## Minimum outcome to record

Whether the crew and the divers are told, and whether that is automatic.

## Outcome

**Decided 2026-12-24 (Aaron Buxbaum, on issue #5576): "Tell crew, offer a diver message."**

- **The crew are told at once**, by the notice that told them it was off (`back_on` in `src/lib/crew-and-boats/crew-notices.ts`). Called off and back on before anybody was told is no news.
- **The divers are told when a staffer says so.** The trip page keeps the offer up until the message is sent, the departure leaves or it is called off again (`trips.back_on_untold_at`), and the send has the usual hold with Undo.
- **A diver already refunded is not told**: "your seat is still yours" would be wrong on a seat nobody has paid for. Neither is a diver whose name the desk has not confirmed. The offer says how many of each there are, so staff can call them.
- **A departure still on a conditions hold offers nothing** until the hold is lifted: it is not running yet.

## Unblocks / follow-up

Nothing waits on this.

Part of the [human decision log](README.md#decision-register).
