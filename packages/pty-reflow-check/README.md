# pty-reflow-check

Compare captured terminal widths and reflow while preserving observations about new bytes.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs pty-reflow-check --help
node cli.mjs pty-reflow-check examples/pty-reflow-check.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
