# Attachment Check

Compare file metadata with explicit requirements and list actionable counts, names, sizes and extension discrepancies.

Use Node 24. Run `node cli.mjs attachment-check --input examples/attachment-check.json --json`.

Input contract `{rules:{count,minCount,maxBytes,extensions,requiredNames},attachments:[{name,size,mediaType}]}`

Run `node --test` for the package checks.
