# Delivery Manifest

Compare deterministic relative-path digest catalogs and report changed, missing and extra files.

Use Node 24. Run `node cli.mjs delivery-manifest --input examples/delivery-manifest.json --json`.

Input contract `{expected:[{path,sha256}],received:[{path,sha256}]}`

Run `node --test` for the package checks.
