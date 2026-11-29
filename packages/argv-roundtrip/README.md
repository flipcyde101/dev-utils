# argv-roundtrip

Compare expected and captured argument arrays across stages and locate the first change.

Requires Node 24. Reads one explicit local JSON file.

## Usage

```sh
node cli.mjs --list
node cli.mjs argv-roundtrip --input examples/argv-roundtrip.json --json
npm test
```

See [input and output](docs/argv-roundtrip.md) for the supported evidence and limitations.
A reported failure or unknown result is valid output. Check the verdict in the JSON.
