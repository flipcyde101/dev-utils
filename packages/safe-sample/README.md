# Safe Sample

Produce a small deterministic JSON sample with synthetic values for marked fields and preserve declared foreign key relationships.

Use Node 24. Run `node cli.mjs safe-sample --input examples/safe-sample.json --json`.

Input contract `{tables:[{name,rows,primaryKey,foreignKeys,replaceColumns}],limit?}`

Run `node --test` for the package checks.
