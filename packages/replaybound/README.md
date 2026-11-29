# ReplayBound v0.1

Offline deterministic lifecycle fixture evaluator. Requires Node 24, no dependencies.

Run `node --test` and `node bin/replaybound.js --input fixtures/demo.json`.
Use `--help` or `--version` for command information.

Input schemaVersion 1 contains up to 100 scenarios, each with a unique nonempty id, up to 64 events and an observed prefix. Events have name and nonempty runId. Observations have state and ordered string effects. STOP emits STOP_REQUEST once. Cleanup confirmation resolves stopped or uncertain runs. Terminal runs do not restart.

PASS means all provided transitions match, FAIL means a proven first divergence, UNKNOWN means observations are missing or no transitions were checked. checked counts compared observations. steps records reference and observed transitions. Counterexamples are shortest prefixes through the first mismatch, not arbitrary subsequence reductions. reduceTrace accepts an independent replay predicate and performs deletion minimization; static observations are never reduced this way.

CLI input is capped at 1 MiB and decoded strictly as UTF-8. Valid evaluations exit 0, invalid input or usage exits 2, unexpected failures exit 1. Diagnostics are static. Fixture results establish no real process or OS behavior. Mutation, independent review and cloud qualification belong to the parent.
