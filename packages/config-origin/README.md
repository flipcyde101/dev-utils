# Config Origin

Walk explicitly ordered configuration layers and report winning value and source only for the requested key; mask sensitive values.

Use Node 24. Run `node cli.mjs config-origin --input examples/config-origin.json --json`.

Input contract `{key,layers:[{name,values}],sensitiveKeys?:[string]}`

Run `node --test` for the package checks.
