# config-output-contract

Check captured CLI JSON shape, field order, and default or override provenance.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs config-output-contract --help
node cli.mjs config-output-contract examples/config-output-contract.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
