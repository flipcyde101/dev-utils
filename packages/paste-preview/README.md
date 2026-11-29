# Paste Preview

Mask selected literals and supported token shapes, optionally collapse exact adjacent repeated lines, and return UTF-8 before/after sizes.

Use Node 24. Run `node cli.mjs paste-preview --input examples/paste-preview.json --json`.

Input contract `{text,literals?:[string],collapseRepeatedLines?:boolean}`

Run `node --test` for the package checks.
