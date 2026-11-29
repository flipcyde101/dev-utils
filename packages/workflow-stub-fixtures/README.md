# workflow-stub-fixtures

Generate synthetic adapter fixtures and check duplicate effects in a bounded replay.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs workflow-stub-fixtures --help
node cli.mjs workflow-stub-fixtures examples/workflow-stub-fixtures.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
