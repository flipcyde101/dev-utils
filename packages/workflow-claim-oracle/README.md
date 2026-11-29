# workflow-claim-oracle

Use Replaybound and captured claims to check versions, retries, and workflow completion.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs workflow-claim-oracle --help
node cli.mjs workflow-claim-oracle examples/workflow-claim-oracle.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
