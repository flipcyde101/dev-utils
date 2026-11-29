# Fixture Shrink

Keep the smallest supported row set that preserves an explicit equality assertion, required IDs and their parent chain. Report absent target without claiming proof.

Use Node 24. Run `node cli.mjs fixture-shrink --input examples/fixture-shrink.json --json`.

Input contract `{rows,target:{field,value},requiredIds?:[string],idField?,parentField?}`

Run `node --test` for the package checks.
