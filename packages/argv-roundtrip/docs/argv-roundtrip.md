# argv-roundtrip

Compares expected and captured argv arrays per stage and pinpoints the first changed boundary. Compares saved data only; executes nothing.

## Input
```
{ "stages": [ { "stage": "container", "expected": ["a","b c"], "captured": ["a","b","c"] } ] }
```
`captured` may be absent or null for a stage that was not captured. All argv items must be strings.

## Output
Top level `status`: `match`, `mismatch`, `unknown`, `invalid`, plus `summary` and per stage results.
- Stage `mismatch` gives `firstChangedIndex`, `kind` (`split`, `merged`, `missing`, `extra`, `changed`), `expected`, `captured`, and lengths. `split` and `merged` include `parts`.
- Stage `unknown`: no captured argv.
- `invalid`: duplicate stage names.

## Limitations
Split and merged detection assumes a single space join. Only the first difference per stage is reported. Does not model shell quoting rules itself. Throws TypeError on malformed input.

## Command
```
node --input-type=module -e "import fs from 'node:fs';import {analyze} from './tools/argv-roundtrip.mjs';console.log(JSON.stringify(analyze(JSON.parse(fs.readFileSync('examples/argv-roundtrip.json','utf8'))),null,1))"
```
