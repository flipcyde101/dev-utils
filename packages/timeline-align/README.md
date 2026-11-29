# Timeline Align

Sort explicit offset-bearing timestamps with signed known clock corrections and list ambiguous local dates separately.

Use Node 24. Run `node cli.mjs timeline-align --input examples/timeline-align.json --json`.

Input contract `{events:[{id,at,offsetSeconds?}]}`

Run `node --test` for the package checks.
