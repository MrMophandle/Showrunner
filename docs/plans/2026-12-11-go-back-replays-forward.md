# Go back replays forward — plan

**Spec:** `docs/specs/2026-12-11-go-back-replays-forward-design.md` (Ryan's rulings of
2026-12-10/11, issue #127). **Branch:** `go-back-replays-forward` off main 5378434 (PR #126).
Tests first per task; every commit guarded on its suite with `&&` (process note, plan 2026-11-04).

## Task 1 · Engine: crossed gates are re-asked

`goBack` writes `crossedGates` into the `gate_returned` payload (spec §3.1). `deriveRunState`'s
`gate_returned` case clears each crossed gate from `steps`/`results` and records `<id>:reasked`
(spec §3.2); the next `gate_answered` on that gate clears the record. `lastGateEventAt` counts a
`gate_returned` that crossed the gate. `runGateStep` prefixes the re-asked gate's message with the
return and the prior approval (spec §3.2 wording). Old logs without the key replay unchanged.
Tests: spec §6 items 1, 2, 4.

## Task 2 · Engine: the derived sweep

`StepBase.derived?: (showRoot) => Promise<string[]>` (spec §3.3). `goBack` takes `showRoot`,
deletes the reset steps' derived paths before appending any event, and `planGoBack` returns
`sweeps`. Episode pipeline declarations per spec §3.4: `tts-generate` (segments dir + manifest),
`audio-mix` (mix), the three renderer steps (generated PNGs, sparing `source: "showrunner"`),
the two sheet steps (the sheet). Tests: spec §6 items 3 and 6, plus the pipeline-declaration test.

## Task 3 · Engine: picks ride the answer

`answerGate` accepts and records `picks` (spec §3.5). Test: spec §6 item 5.

## Task 4 · Console server

Gate route passes picks into `answerGate`; go-back POST passes `ctx.showRoot` and both go-back
routes return `sweeps`; `CastingGuest.prior` filled by `castingOf` from the last approved casting
answer, present only when the take is still listed (spec §4.1). Tests: spec §6 console items.

## Task 5 · Console client

Casting picker pre-selects `prior`, with the gone-take line; go-back preview wording per spec
§4.2 (re-asked gates, carried picks, the sweep line, hand-made kept). Projection tests where the
logic is pure.

## Task 6 · Suites and the record

All four suites green (engine, tools, console, scripts); the show-name grep prints nothing; the
deferred record written; PR for Ryan's approval — he merges, `Showrunner-prod` pulls.
