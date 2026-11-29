# Restore Sample

Choose repeatable sample indices and verify actual supplied restore digests; report fraction tested. No backup writes from this projection.

Use Node 24. Run `node cli.mjs restore-sample --input examples/restore-sample.json --json`.

Input contract `{expected:[{path,sha256,size}],restored:[{path,sha256}],count,seed}`

Run `node --test` for the package checks.
