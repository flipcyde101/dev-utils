# oci-platform-proof

Cross-check requested OCI architecture with descriptor, config, and exported artifact evidence.

Use Node.js 24 or later. Run the command with one explicit JSON fixture.

```text
node cli.mjs oci-platform-proof --help
node cli.mjs oci-platform-proof examples/oci-platform-proof.json
node --test
```

The included synthetic example is expected to report `pass`. The fixture tests cover the comparator and its input rules.

SOURCE.json records the source commit, tree and Git blob identities for the files copied from the portfolio toolkit.
