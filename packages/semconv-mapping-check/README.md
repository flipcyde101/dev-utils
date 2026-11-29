# semconv-mapping-check

Compare captured operation mappings with a pinned, supplied semantic-convention table.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs semconv-mapping-check --help
node cli.mjs semconv-mapping-check examples/semconv-mapping-check.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
