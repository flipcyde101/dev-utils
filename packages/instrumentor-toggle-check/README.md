# instrumentor-toggle-check

Check recorded enable, disable, and discovery behavior across instrumentation startup scenarios.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs instrumentor-toggle-check --help
node cli.mjs instrumentor-toggle-check examples/instrumentor-toggle-check.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
