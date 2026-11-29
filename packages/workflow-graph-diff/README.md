# workflow-graph-diff

Compare sanitized workflow node identities, routes, and behavior-relevant ordering.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs workflow-graph-diff --help
node cli.mjs workflow-graph-diff examples/workflow-graph-diff.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
