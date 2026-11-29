# Spreadsheet Export Check

Check expected fixed-width IDs, dates, decimal locale, and unexpected formula-looking values without evaluating cells.

Use Node 24. Run `node cli.mjs spreadsheet-export-check --input examples/spreadsheet-export-check.json --json`.

Input contract `{csv,columns:[{name,kind,width?}],decimalSeparator?}`

Run `node --test` for the package checks.
