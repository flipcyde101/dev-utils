# metric-window-check

Compare instrumented timing boundaries with a reported metric using explicit units.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs metric-window-check --help
node cli.mjs metric-window-check examples/metric-window-check.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
