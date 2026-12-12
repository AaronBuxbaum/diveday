# Model charts

Each `.mmd` file here is a Mermaid state diagram of what one model walk explored: the named states a
seat, a payment or a waiver reached and the steps between them, drawn so the owner can see how a
seat moves between booked, waiting and aboard without reading code. A model test draws one by
calling `walkAndChart(world, { name, state, step })` from `src/test/model-walk.ts` in place of
`walkEveryState(world)`; `state` collapses a raw state to a named one, so a chart has tens of nodes,
not hundreds.

The chart is the test's file snapshot: a walk that explores something the committed chart does not
show fails. After a deliberate model change, rerun the test with `-u`
(`pnpm test src/db/bookings/seat-capacity.model.test.ts -u`) and commit the chart with it.

`model-walk-example.mmd` is the helper's own test.
