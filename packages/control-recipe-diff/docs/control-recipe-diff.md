# control-recipe-diff

Compares a parent and a candidate run plan against an explicit list of allowed differences.

Input JSON:
- `parent`, `candidate`: normalized plans. Each needs `revision`, `command` and `runner`.
- Nested objects are compared by dotted path (`env.TZ`). Arrays of primitives, such as argv, compare as ordered values.
- Arrays of objects, such as `fixtures`, need a unique string `id` per entry. Entries become `fixtures[id]`.
- `allowedDifferences`: required array of paths. `a.b` matches exactly or its fields, `a.*` matches everything below `a`.
- `mustMatch` (optional): paths that must never differ.

Output JSON: `state`, `differences` (path, kind, parent, candidate, allowed), `unusedAllowances`, `summary`.

States:
- `identical`: no differences.
- `controlled`: every difference is on the allowed list.
- `uncontrolled`: at least one difference is not allowed, such as a fixture on one side only.
- `unknown`: `revision`, `command` or `runner` is missing from either plan.
- `invalid`: an allowance overlaps `mustMatch`.

Malformed input (non-object plans, missing `allowedDifferences`, duplicate or missing fixture ids) throws TypeError.

Limitations:
- Compares plan data only. It never runs commands or checks that a plan matches what ran.
- Path matching is exact, with no globbing beyond a trailing `.*`.

Command (once the shared CLI registers it): `node cli.mjs control-recipe-diff examples/control-recipe-diff.json`
