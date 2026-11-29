# informer-readiness-check

Compare recorded informer registration, sync, readiness, and timeout events.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs informer-readiness-check --help
node cli.mjs informer-readiness-check examples/informer-readiness-check.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
