# control-recipe-diff

Compare two supplied experiment plans against their explicit allowed differences.

Requires Node 24. Reads one explicit local JSON file.

## Usage

```sh
node cli.mjs --list
node cli.mjs control-recipe-diff --input examples/control-recipe-diff.json --json
npm test
```

See [input and output](docs/control-recipe-diff.md) for the supported evidence and limitations.
A reported failure or unknown result is valid output. Check the verdict in the JSON.
