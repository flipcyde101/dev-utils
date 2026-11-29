# submit-envelope-check

Measure rendered arguments, environment and request size against supplied submission limits.

Requires Node 24. Reads one explicit local JSON file.

## Usage

```sh
node cli.mjs --list
node cli.mjs submit-envelope-check --input examples/submit-envelope-check.json --json
npm test
```

See [input and output](docs/submit-envelope-check.md) for the supported evidence and limitations.
A reported failure or unknown result is valid output. Check the verdict in the JSON.
