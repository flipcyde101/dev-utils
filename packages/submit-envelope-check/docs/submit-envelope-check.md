# submit-envelope-check

Measures rendered argument, environment and request sizes against a supplied provider limit file. Reads saved JSON only; runs nothing.

## Input
```
{ "limits": { "maxArgChars", "maxArgs", "maxEnvChars", "maxEnvVarChars", "maxRequestChars" },
  "steps": [ { "id": "build", "args": ["..."], "env": { "K": "V" } } ],
  "request": "<rendered string or object>" }
```
Every limit is optional but must be a positive integer. Sizes count code points. Env size counts `NAME=value` plus one separator per entry.

## Output
`status`: `pass`, `fail`, `unknown`, `invalid`, plus `summary`, `violations` (step, kind, argIndex, size, limit), `unknowns`, `measurements`.
- `fail`: any size exceeds its limit. A 22,942 char argument against 10,000 names the step and argument index.
- `unknown`: no limits given, env limit set but a step has no env, request limit set but no request, or nothing measurable (for example `steps: []` or only empty arg rows with just `maxArgChars`). `pass` needs at least one real measurement.
- `invalid`: duplicate step ids (attribution is ambiguous).

## Optional raw package metadata (C15)
```
"packages": [ { "step": "install",
  "expected": { "name", "version", "tarball?", "integrity?", "bytes?", "sha256?" },
  "supplied": { "tarball", "name", "version", "integrity", "bytes", "sha256" } } ]
```
`expected` is the reviewed identity; `supplied` is the raw metadata of the actually selected tarball (same digest and byte conventions as `embedded-driver-proof`: lowercase 64 hex SHA-256, integer bytes). Every field defined in `expected` is compared exactly. The supplied `tarball` is the intended operand as rendered (for example `./vendor/tool-1.2.3.tgz`). It must equal, after path normalization (backslashes to `/`, `.` and empty segments dropped), exactly one positional operand of the named step, which ties the package to that rendered step (`packageChecks[].argIndex`). Operands are parsed with a fixed grammar: `args[0]` is the command word; `--opt=value` and listed value flags (`--cache VALUE`, `--prefix`, `--registry`, `--userconfig`, `--globalconfig`, `--tag`, `--loglevel`, `--workspace`/`-w`, `--omit`, `--include`, `--install-strategy`) are never operands, nor are their values; listed boolean flags are skipped; `--` ends flags. An unsupported flag, a value flag with no value, a non-command first argument, or the tarball appearing as two operands makes the step ambiguous and gives `unknown`. No matching operand gives `packageNotInStep`.
- `fail`: a field differs (`packageMismatch`, with `field`, `expected`, `actual`) or the tarball is not in the step args (`packageNotInStep`). These are separate violations from `argChars` and the other size kinds, so an oversize argument and a wrong package are each visible, with or without the other.
- `unknown`: `supplied` absent, an expected field missing from `supplied`, a step id not in `steps`, or no supplied tarball to tie to the step. Unknown evidence never passes.
- When `packages` is absent the output has no `packageChecks` key and is unchanged.

## Limitations
Measures characters, not bytes or provider specific encoding. Does not know real provider limits; supply them. Throws TypeError on malformed input.

## Command
```
node --input-type=module -e "import fs from 'node:fs';import {analyze} from './tools/submit-envelope-check.mjs';console.log(JSON.stringify(analyze(JSON.parse(fs.readFileSync('examples/submit-envelope-check.json','utf8'))),null,1))"
```
